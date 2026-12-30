"use client";

// The cart of /catalog: the floating button, the drawer, and sending the order.
//
// The lines live in lib/cartStore.ts. A line keeps the price it was filled with;
// placeOrder reads everything fresh from the database before it sends anything.

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import PhoneBar, { barItem, CartFace, finishName } from "../components/PhoneBar";
import ProductImage from "../components/ProductImage";
import { useAuth } from "../../lib/auth";
import { cartIsOpen, cartSum, cartWanted, getCart, takeOutOfCart, updateCart as changeCart, useCart, type Cart, type CartLine } from "../../lib/cartStore";
import { refreshCatalog } from "../../lib/catalogStore";
import { PHONE_DISPLAY, PHONE_TEL, VAT_RATE } from "../../lib/config";
import { featureFlags } from "../../lib/featureFlags";
import { currentUid } from "../../lib/identity";
import { saveLast } from "../../lib/lastAnswer";
import { customerIsOld, endOrder, forgetOrder, freshCustomer, getComing, getOrderFor, getTerms, repriceOrder, updateCustomer, useComing, useOrderFor, useShopCatalog } from "../../lib/orderFor";
import { askForWhom } from "../../lib/newOrder";
import { setNote, useNote } from "../../lib/orderNote";
import { NO_TERMS, withTerms } from "../../lib/orderTerms";
import { isPhoneLoginEmail } from "../../lib/phoneLogin";
import { buildPriceMap, regularPrice, resolvePrice, type PriceOverrideRow } from "../../lib/pricing";
import { describeQuantity, MAX_UNITS, resolveQuantity, roundedNote, stepOf } from "../../lib/quantity";
import { useShopSettings } from "../../lib/siteSettings";
import { supabase } from "../../lib/supabaseClient";
import { countLabel, disabledBtn, discountPct, ils, num, tokens } from "../../lib/ui";
import { useManagerKit } from "./managerKit";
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

/** After a line went out, the next one stands under his finger: so long a second tap on it means the first one. */
const DOUBLE_TAP_MS = 500;

/** After an answer that changed the sum. A second tap of a double one does not send it: he has to read it first. */
const REST_MS = 1200;

/** The button of a manager then. */
const NEW_SUM = "שליחה בסכום המעודכן";

const OFFLINE = "אין חיבור לאינטרנט, וההזמנה לא נשלחה. העגלה שמורה: נסו שוב כשהחיבור יחזור.";

/** A manager gets from a line to its product: the page of the product takes the place of the open cart in the history. */
function Thing({ at, label, children }: { at: (() => void) | null; label?: string; children: ReactNode }) {
  return at ? <button type="button" onClick={at} aria-label={label} className={css.thing}>{children}</button> : <>{children}</>;
}

/** The open cart is a step of its own in the history, so the phone's back button closes it and does not leave the
 *  catalogue. The step says whose cart it is: whoever signs in next in this page does not find it open. */
const cartStep = () => (window.history.state as { ktCart?: string } | null)?.ktCart;

/** What gets the cursor stops between the head and the end of the cart, which are higher with big letters (catalog.module.css). */
const tellFoot = (foot: HTMLElement | null) => {
  const cart = foot?.closest<HTMLElement>("[role=dialog]"), head = cart?.querySelector<HTMLElement>(`.${css.drawerHead}`);
  if (!foot || !cart || !head || typeof ResizeObserver === "undefined") return;
  const seen = new ResizeObserver(() => { cart.style.setProperty("--foot", `${foot.offsetHeight}px`); cart.style.setProperty("--head", `${head.offsetHeight}px`); });
  seen.observe(foot);
  seen.observe(head);
  return () => seen.disconnect();
};

/** What he typed into a quantity counts when he leaves the field, and a field that disappears is never left. */
const leaveField = () => { (document.activeElement as HTMLElement | null)?.blur(); };

/** What the check before sending changed in the cart. All of it, by name: whoever orders 60 products cannot look for it.
 *  `press`: what he does then, with the name that the button has. */
function whatChanged(gone: string[], repriced: string[], rounded: string[], left: number, tooSmall: boolean, press: string): string {
  if (!left) return `${gone.length === 1 ? "המוצר שהיה בעגלה כבר לא זמין" : "כל המוצרים שהיו בעגלה כבר לא זמינים"}, והעגלה ריקה עכשיו. בחרו מוצרים אחרים בקטלוג.`;
  const some = (names: string[]) => names.slice(0, 5).join(", ") + (names.length > 5 ? ` ועוד ${num(names.length - 5)}` : "");
  return [
    gone.length > 0 && `${gone.length === 1 ? "מוצר אחד כבר לא זמין והוסר" : `${num(gone.length)} מוצרים כבר לא זמינים והוסרו`} מהעגלה: ${gone.join(", ")}.`,
    repriced.length > 0 && `המחיר התעדכן מאז שהוספתם לעגלה: ${some(repriced)}.`,
    rounded.length > 0 && `הכמות עודכנה למארזים שלמים: ${some(rounded)}.`,
    // Not how much is missing: the line above says it, and it goes along while he adds something.
    tooSmall ? `הסכום ירד מתחת למינימום. השלימו את העגלה ${press}.` : `בדקו את הסכום ${press}.`,
  ].filter(Boolean).join(" ");
}

/** What became of the order in Rivhit, for the manager who sent it. */
export type Pushed = { doc: number | null; problem?: string };
export type Placed = { id: string; /** The customer a manager ordered for. */ forWhom?: string; pushed?: Promise<Pushed> };

/** `away`: a product is open, and a product has no cart button beside it. */
export default function CartDrawer({ away, setPlaced }: { away: boolean; setPlaced: (p: Placed) => void }) {
  const { session, profile, loading, isManager, refreshProfile } = useAuth();
  const router = useRouter();
  const chosen = useOrderFor(), coming = useComing();
  /** The customer a manager orders for. A customer orders for himself, whatever is stored on his phone. */
  const forWhom = isManager ? chosen : null;
  const uid = session?.user.id;
  const { minOrder: shopMinimum, vatIncluded: vatLabel } = useShopSettings();
  // The minimum is for customers. The database says the same (validate_order_min).
  const minOrder = isManager ? 0 : shopMinimum;
  // The discount and the special prices are those of the prices on the screen.
  const { byId: products, discount, priceMap } = useShopCatalog();
  const cart = useCart();
  // Only his own: an order may still be on its way when somebody else signs in on this phone.
  const updateCart: typeof changeCart = (next) => { if (currentUid() === uid) changeCart(next); };
  // The last line deleted from the drawer, held so it can be put back exactly.
  // Deleting is the one cart action with no inverse — the stepper can always be
  // stepped the other way, but a removed line takes its quantity with it, and a
  // wholesale line is often 120 units typed by hand. Nothing here is persisted:
  // it lives for as long as the drawer is open. `at`: its place among the lines.
  const [undoLine, setUndoLine] = useState<{ id: string; line: CartLine; at: number } | null>(null);
  const tookOutAt = useRef(-DOUBLE_TAP_MS);
  /** The line whose number was rounded up to whole packs just now. */
  const [rounded, setRounded] = useState("");
  const note = useNote();
  // What he typed; until then what his profile says.
  const [typedName, setContactName] = useState<string | null>(null);
  const [typedPhone, setContactPhone] = useState<string | null>(null);
  const contactName = typedName ?? (isManager ? forWhom?.name : profile?.full_name) ?? "";
  const contactPhone = typedPhone ?? (isManager ? forWhom?.phone : profile?.phone) ?? "";
  // The name he typed is of somebody at that customer.
  const card = forWhom ? forWhom.rivhit_id || forWhom.name : "";
  const [wasCard, setWasCard] = useState(card);
  if (wasCard !== card) { setWasCard(card); if (wasCard) setContactName(null); }
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<ReactNode>("");
  /** The order is another one than he pressed "send" for. The next press is a new decision: the button rests a moment, and says so. */
  const [other, setOther] = useState<"" | "rests" | "ready">("");
  // What was said of one order is not for the next: of another customer, or in a cart that was empty.
  const about = `${card}|${Object.keys(cart).length > 0}`;
  const [wasAbout, setWasAbout] = useState(about);
  if (wasAbout !== about) { setWasAbout(about); if (isManager && Object.keys(cart).length && !submitting) { setError(""); setOther(""); } }
  // Also when the page was loaded again while the cart was open: a phone does that by itself to a page in the background.
  // (Not a drawing over the HTML of the build: there nobody is signed in yet, and with his name it starts anew, see its key.)
  const [cartOpen, setCartOpen] = useState(() => cartWanted() || (uid !== undefined && cartStep() === uid));
  const kit = useManagerKit(isManager, cartOpen);
  const openCart = () => { setUndoLine(null); setRounded(""); setCartOpen(true); };
  /** Why the order did not go out. He may have closed the cart while it was on its way ("back" does): then it opens again. */
  const say = (why: ReactNode) => { setError(why); setCartOpen(true); };
  const isOther = (why: ReactNode) => { say(why); setOther("rests"); setTimeout(() => setOther((x) => x && "ready"), REST_MS); };
  // "To the cart" on the product that was open in this page.
  const [was, setWas] = useState(away);
  if (was !== away) { setWas(away); if (!away && cartWanted()) openCart(); }
  /** The order of the last try, when no server said whether its lines arrived. Before the same goes out once more, we ask again. */
  const doubt = useRef<{ id: string; what: string } | null>(null);

  const lines = useMemo(
    () => Object.entries(cart).map(([id, v]) => ({ id, ...v })),
    [cart]
  );
  const cartTotal = useMemo(() => cartSum(lines), [lines]);
  const itemCount = useMemo(() => lines.reduce((s, l) => s + l.qty, 0), [lines]);

  // A11y for the cart drawer — the same dialog pattern the public catalogs'
  // ProductPreview already follows: Escape closes, Tab cycles inside the
  // drawer only, the page behind is scroll-locked, focus lands on the close
  // button when it opens and returns to the floating cart button on close.
  const drawerRef = useRef<HTMLDivElement | null>(null);
  const cartCloseRef = useRef<HTMLButtonElement | null>(null);
  const cartOpenerRef = useRef<HTMLButtonElement | null>(null);
  /** The same button in the bar of a phone. One of the two is on the screen. */
  const barOpenerRef = useRef<HTMLButtonElement | null>(null);
  // Above the button that he pressed; in a cart that is empty now, at its top. A manager's button is always in sight, so his begins
  // under the head: with many products it is longer than the screen.
  const alertRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => { if (cartOpen && isManager) repriceOrder(); }, [cartOpen, isManager]);
  useEffect(() => { if (error) alertRef.current?.scrollIntoView({ block: isManager ? "start" : "center" }); }, [error, isManager]);
  useEffect(() => {
    if (!cartOpen) return;
    cartIsOpen();
    const close = () => { leaveField(); setCartOpen(false); };
    if (cartStep() !== uid) window.history.pushState({ ...window.history.state, ktCart: uid }, "");
    // A question that stood over the cart has a step of its own: then only that one is gone.
    const onPop = () => { if (cartStep() !== uid) close(); };
    window.addEventListener("popstate", onPop);
    cartCloseRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        close();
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
    // The page behind does not scroll. On a computer it loses its scrollbar by that, and would jump sideways: the place of
    // the bar is kept. (Not with scrollbar-gutter: the dark layer does not cover it, and a light strip stays beside it.)
    const { body, documentElement: page } = document, { overflow, paddingLeft, paddingRight } = body.style, bar = window.innerWidth - page.clientWidth;
    if (bar > 0) body.style[page.getBoundingClientRect().left > 0 ? "paddingLeft" : "paddingRight"] = `${bar}px`;
    body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("popstate", onPop);
      // Closed in another way: that step goes too. Not when his sign-in ended: then the sign-in page takes its place.
      if (cartStep() === uid && currentUid() === uid) window.history.back();
      document.removeEventListener("keydown", onKey);
      Object.assign(body.style, { overflow, paddingLeft, paddingRight });
      // The floating cart button unmounts while the drawer is open and only
      // remounts after this cleanup — hand focus back on the next tick, once
      // the fresh button is in the DOM. No-op when it isn't (e.g. order sent).
      // Reading the ref LATE is the point here: the usual "copy ref.current
      // into the effect" fix would capture the unmounted node.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      setTimeout(() => { cartOpenerRef.current?.focus(); barOpenerRef.current?.focus(); }, 0);
    };
  }, [cartOpen, uid]);

  /** The order is in, with all its lines. */
  const done = (uid: string, id: string, sent: Cart, forWhom: string | undefined) => {
    doubt.current = null;
    // Into Rivhit, as a quote. Not waited for: the order is stored, and one that Rivhit does not take now waits on
    // the server and goes by itself (supabase/functions/rivhit-push).
    const pushed = supabase.functions
      .invoke("rivhit-push", { body: { action: "push_order", order_id: id } })
      .then(async ({ data, error }): Promise<Pushed> => {
        const doc = Number((data as { doc_id?: number } | null)?.doc_id) || null;
        if (!error) return { doc };
        const answer = await (error as { context?: Response }).context?.json?.().catch(() => null) as { state?: string; error?: string } | null;
        return answer?.state === "refused" || answer?.state === "stuck" ? { doc: null, problem: answer.error } : { doc: null };
      })
      .catch((): Pushed => ({ doc: null }));
    // Somebody else may have signed in here meanwhile: it is not his order.
    if (currentUid() === uid) setPlaced(isManager ? { id, forWhom, pushed } : { id });
    takeOutOfCart(uid, sent, isManager);
    // The next order is for somebody else, at the prices of everybody.
    if (isManager && currentUid() === uid) { endOrder(); setContactName(null); setContactPhone(null); } else if (isManager) forgetOrder(uid);
    setNote("", false, uid);
    setCartOpen(false);
  };

  const placeOrder = async () => {
    // As they are stored now, and not as they were drawn: a quantity he was still typing has just come in (send, below).
    const lines = Object.entries(getCart()).map(([id, v]) => ({ id, ...v }));
    if (!session || currentUid() !== uid || lines.length === 0 || submitting) return;
    // Without a network the questions below take 7 seconds to give up. A browser that is wrong about it gets its way with the second press.
    if (navigator.onLine === false && error !== OFFLINE) { setError(OFFLINE); return; }
    // Identity is guaranteed: email always comes from the session, and
    // name/business fall back to the signup metadata if the profile is empty.
    const meta = (session.user.user_metadata ?? {}) as Record<string, string>;
    const forNow = isManager ? getOrderFor() : null, terms = isManager ? getTerms() : NO_TERMS;
    if (isManager && !forNow) { setError("בחרו לאיזה לקוח ההזמנה, למעלה בעגלה."); return; }
    const name = [contactName, forNow?.name, profile?.full_name, meta.full_name].map((x) => x?.trim()).find(Boolean);
    // Whoever orders for a customer does not leave his own number on the order.
    const phone = (forNow ? [contactPhone, forNow.phone] : [contactPhone, profile?.phone, meta.phone]).map((x) => x?.trim()).find(Boolean) ?? "";
    // The manager calls about every order.
    if (!name) { setError("חסר שם איש קשר. מלאו אותו ושלחו שוב."); return; }
    if (!forNow && phone.replace(/\D/g, "").length < 9) { setError("מספר הטלפון חסר או לא מלא. כתבו מספר מלא, למשל 050-1234567, ושלחו שוב."); return; }
    setSubmitting(true);
    setError("");
    setOther("");
    try {
      type FreshRow = {
        id: string; name: string; price: number; is_active: boolean;
        unit_name?: string | null; display_qty?: number | null; display_name?: string | null;
        carton_qty?: number | null; min_order_qty?: number | null; order_step?: number | null; sell_by?: string | null;
      };
      // All that the order depends on, read from the database now and side by side.
      // Products in chunks of 100, so even a huge cart never builds a query string
      // longer than the gateway allows.
      const ids = lines.map((l) => l.id);
      const [customer, me, special, ...fresh] = await Promise.all([
        forNow && freshCustomer(forNow),
        supabase.from("profiles").select("*").eq("id", session.user.id).maybeSingle(),
        supabase.from("price_overrides").select("product_id,user_id,price"),
        ...Array.from({ length: Math.ceil(ids.length / 100) }, (_, i) => supabase
          .from("products")
          .select("id,name,price,is_active,unit_name,display_qty,display_name,carton_qty,min_order_qty,order_step,sell_by")
          .in("id", ids.slice(i * 100, (i + 1) * 100))),
      ]);
      // Use the freshest discount straight from the DB for THIS order — a
      // discount granted or changed mid-session must not be missed. On any
      // failure we keep the session value (fail-safe: worst case is the
      // discount the customer already sees).
      if (forNow) {
        if (!customer) throw new Error("no answer about the customer");
        if (customer === "gone") { say(`הכרטיס של ${forNow.name} כבר לא פעיל ברווחית. בחרו לקוח אחר, למעלה בעגלה.`); return; }
        // He chose another one while this was on its way.
        const still = getOrderFor();
        if (still?.rivhit_id !== forNow.rivhit_id || still.name !== forNow.name) { isOther("הלקוח הוחלף בינתיים. בדקו את העגלה ושלחו שוב."); return; }
      }
      const his = customer && customer !== "gone" ? customer : null;
      const d = his ? his.discount_percent : me.data ? discountPct((me.data as { discount_percent?: number | null }).discount_percent) : discount;
      if (!his && d !== discount) refreshProfile().catch(() => {});
      // Re-read the manager-set prices too, for the same reason the discount is
      // re-read: one that changed mid-session must be caught HERE, where the
      // customer is asked to confirm, rather than by the DB trigger rejecting
      // the order with a raw "price mismatch". No answer is not "no special
      // prices": then the ones already loaded count.
      // On top of them what he set for this order. So a price that was set by hand is never "a price that changed".
      const freshMap = special.error ? priceMap : withTerms(buildPriceMap([...((special.data as PriceOverrideRow[] | null) ?? []), ...(his?.overrides ?? [])], his ? his.user_id : session.user.id), terms);
      // The screen follows, or the cart would be put back to the old prices at the next change.
      if (his && (d !== forNow!.discount_percent || JSON.stringify(his.overrides) !== JSON.stringify(forNow!.overrides))) updateCustomer(his);
      void refreshCatalog("member", true);
      // Reconcile the cart against the DB (the single source of truth) before
      // ordering: drop sold-out items and refresh changed prices IN THE CART.
      // If anything changed, update the cart and ask the customer to review and
      // confirm again — so an order is never placed on a stale/tampered price or
      // on an unavailable item, and the total shown always matches what is sent.
      const byId = new Map<string, FreshRow>();
      for (const { data, error: pErr } of fresh) {
        if (pErr) throw pErr;
        for (const p of (data ?? []) as FreshRow[]) byId.set(p.id, p);
      }
      const gone: string[] = [];
      const repriced: string[] = [];
      // Wave 3: quantities are re-normalized against the FRESH row (pack sizes
      // may have changed since the line was added) — a changed quantity blocks
      // the order the same way a changed price does.
      const packs: string[] = [];
      const reconciled: Cart = {};
      for (const l of lines) {
        const p = byId.get(l.id);
        if (!p || p.is_active === false) { gone.push(l.name); continue; }
        // CRITICAL: resolve the price the SAME way as at add-to-cart time
        // (resolvePrice is shared), otherwise every discounted customer — and
        // now every customer with a manager-set price — would hit a false
        // "price changed" and have the cart rewritten to full price.
        const freshPrice = resolvePrice(p.id, Number(p.price) || 0, freshMap, terms.pct || d);
        if (Math.abs(freshPrice - (Number(l.price) || 0)) > 0.001) repriced.push(p.name ?? l.name);
        let qty = l.qty;
        if (ffQty) {
          const r = resolveQuantity(p, l.qty);
          if (r.units !== l.qty) packs.push(p.name ?? l.name);
          qty = r.units;
        }
        reconciled[l.id] = {
          qty, name: p.name ?? l.name, price: freshPrice, sku: l.sku, picture_link: l.picture_link,
          ...(ffQty ? { display_qty: p.display_qty ?? null, display_name: p.display_name ?? null } : {}),
        };
      }
      const validLines = Object.entries(reconciled).map(([id, v]) => ({ id, ...v }));
      const freshTotal = cartSum(validLines);
      if (gone.length || repriced.length || packs.length) {
        // Only what was checked. What he changed or added meanwhile, in the list behind or in another tab, stays.
        updateCart((c) => {
          const next = { ...c };
          for (const { id, qty } of lines) {
            const now = c[id], checked = reconciled[id];
            if (!checked) delete next[id];
            else if (now) next[id] = now.qty === qty ? checked : { ...checked, qty: now.qty };
          }
          return next;
        });
        isOther(whatChanged(gone, repriced, packs, validLines.length, freshTotal < minOrder, isManager ? `ולחצו על ״${NEW_SUM}״` : "ולחצו שוב על ״שליחת הזמנה למנהל״"));
        return;
      }
      if (minOrder > 0 && freshTotal < minOrder) {
        say(`מינימום הזמנה: ₪${num(minOrder)}. עדכנו את העגלה ונסו שוב.`);
        return;
      }

      const linesOf = (id: string) => supabase.from("order_items").select("id", { count: "exact", head: true }).eq("order_id", id);
      // Another word in the note makes it another order: what he typed is never dropped.
      const what = JSON.stringify([validLines, note, contactName, contactPhone, his?.rivhit_id, his?.added]);
      if (doubt.current?.what === what) {
        const { count, error: none } = await linesOf(doubt.current.id);
        if (none) throw none;
        if (count === validLines.length) { done(session.user.id, doubt.current.id, reconciled, his?.name); return; }
      }
      doubt.current = null;

      const { data: order, error: oErr } = await supabase
        .from("orders")
        .insert({
          user_id: session.user.id,
          total: freshTotal,
          note,
          contact_name: name,
          contact_phone: phone,
          // A phone account's internal sign-in address is not a mailbox.
          contact_email: his || isPhoneLoginEmail(session.user.email) ? "" : (session.user.email ?? ""),
          business_name: his ? his.name : profile?.business_name || meta.business_name || "",
          status: "new",
          // Exactly one of the two.
          ...(his?.added ? { new_customer: his.added } : his ? { rivhit_customer_id: his.rivhit_id } : {}),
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
        // On all the lines or on none: a row without it, beside one that has it, would be written as null.
        ...(terms === NO_TERMS ? {} : { manual_price: terms.pct > 0 || terms.prices[l.id] !== undefined }),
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
      done(session.user.id, order.id, reconciled, his?.name);
    } catch {
      say(<>שליחת ההזמנה נכשלה, והעגלה שמורה. בדקו את החיבור ונסו שוב.{!isManager && <> אם זה חוזר, התקשרו אלינו: <a href={`tel:${PHONE_TEL}`} dir="ltr">{PHONE_DISPLAY}</a></>}</>);
    } finally {
      setSubmitting(false);
    }
  };
  /** /account opens with the list of the last visit, and that one is out of date from here on: also when only
   *  the answer gets lost, and also when he looked at it in between. So it asks the server first. */
  const send = () => {
    // A screen reader presses the button without taking the cursor out of the field.
    if (document.activeElement instanceof HTMLInputElement) leaveField();
    // The prices of the customer he has just chosen are on their way.
    if (getComing() !== null) return;
    // Asked right here, and not at the other end of a cart of 38 lines.
    if (kit && (!getOrderFor() || customerIsOld())) { askForWhom(); return; }
    const forgetList = () => saveLast("orders", undefined);
    forgetList();
    void placeOrder().then(forgetList);
  };

  // Whoever chooses products for a customer often does it in front of him: how many products, and the sum only in the cart.
  const finish = finishName(lines.length);
  const total = <div className={css.totalRow}><span>סה״כ</span><span>{ils(cartTotal)}</span></div>;
  return (
    <>
      {/* For whoever does not see it: "הוספה" on a card says nothing by itself. An open product says it in its own words. */}
      <p role="status" className={css.srOnly}>{itemCount > 0 && !away && isManager ? `בהזמנה ${countLabel(lines.length)}` : itemCount > 0 && !away ? `בעגלה ${itemCount === 1 ? "יחידה אחת" : `${num(itemCount)} יחידות`}, ${ils(cartTotal)}` : ""}</p>
      {itemCount > 0 && !cartOpen && !away && (
        <button ref={cartOpenerRef} onClick={openCart} aria-haspopup="dialog" className={css.fab} style={{ insetInlineStart: 20, bottom: ffMobile ? "calc(20px + env(safe-area-inset-bottom))" : 20 }}>
          🛒 {isManager ? finish : <>העגלה ({num(itemCount)}{"\u00a0"}יח׳) · {ils(cartTotal)}</>}
        </button>
      )}

      {!cartOpen && !away && (
        <PhoneBar cart={(
          <button ref={barOpenerRef} type="button" onClick={openCart} aria-haspopup="dialog" className={barItem}
            aria-label={isManager ? finish : itemCount > 0 ? `העגלה (${num(itemCount)}\u00a0יח׳) · ${ils(cartTotal)}` : "העגלה"}><CartFace sum={cartTotal} products={isManager ? lines.length : undefined} /></button>
        )} />
      )}

      {cartOpen && (
        // A tap beside it does not throw away a customer who is half written.
        <div onClick={() => { if (!drawerRef.current?.querySelector("form")) setCartOpen(false); }} className={css.overlay}>
          <div ref={drawerRef} role="dialog" aria-modal="true" aria-label="עגלת הקניות" onClick={(e) => e.stopPropagation()} className={css.drawer}>
            <div className={css.drawerHead}>
              <h2 className={css.drawerTitle}><span aria-hidden="true" className={css.drawerTitleIcon}>🛒</span>{isManager ? `העגלה${lines.length ? ` (${countLabel(lines.length)})` : ""}` : <>העגלה ({num(itemCount)}{"\u00a0"}יח׳)</>}</h2>
              <button ref={cartCloseRef} onClick={() => setCartOpen(false)} aria-label="סגירת העגלה" className={css.closeBtn}>×</button>
            </div>
            <div className={css.drawerBody}>
            {/* The "items sold out and were removed" explanation is also visible
                when the reconcile emptied the whole cart. */}
            {error && lines.length === 0 && <div ref={alertRef} role="alert" className={css.alert}>{error}</div>}
            {ffCartDelete && undoLine && (
              <div role="status" className={css.undo}>
                <span className={css.undoText}>
                  ״{undoLine.line.name}״ נמחק מהעגלה.
                </span>
                <button
                  onClick={() => {
                    updateCart((c) => {
                      const next = Object.entries(c).filter(([id]) => id !== undoLine.id);
                      next.splice(undoLine.at, 0, [undoLine.id, undoLine.line]);
                      return Object.fromEntries(next);
                    });
                    repriceOrder(); // the prices may be others by now
                    setUndoLine(null);
                  }}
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
                {/* What is on its way does not change any more. */}
                <fieldset disabled={submitting} className={css.contents}>
                {isManager && (kit ? <kit.CustomerBox /> : <div aria-hidden="true" style={{ minHeight: 130 }} />)}
                <div className={css.lines}>
                  {lines.map((l, at) => {
                    // Wave 3: the drawer is a path into the cart too — when the
                    // flag is on its stepper moves by the pack size and every
                    // change is normalized. Lines without pack fields (old
                    // carts, flag off) behave as unit products, exactly as today.
                    const lp = lineQtyProduct(l);
                    const lineStep = ffQty ? stepOf(lp) : 1;
                    // A line does not know how its photo must be turned; the catalogue does.
                    const row = products.get(l.id);
                    const changeLineQty = (n: number) => {
                      const asked = Math.min(n, MAX_UNITS);
                      const { units: q, wasAdjusted } = ffQty ? resolveQuantity(lp, asked) : { units: asked, wasAdjusted: false };
                      setRounded(wasAdjusted ? l.id : "");
                      // Whichever way it goes out, it can come back.
                      if (q <= 0) { tookOutAt.current = performance.now(); setUndoLine({ id: l.id, line: cart[l.id], at }); }
                      updateCart((c) => {
                        const next = { ...c };
                        // Another tab may have taken the line out meanwhile.
                        if (q <= 0 || !c[l.id]) delete next[l.id]; else next[l.id] = { ...c[l.id], qty: q };
                        return next;
                      });
                    };
                    const press = (n: number) => { if (performance.now() - tookOutAt.current >= DOUBLE_TAP_MS) changeLineQty(n); };
                    return (
                      <div key={l.id} className={css.line} style={{ flexWrap: ffCartDelete ? "wrap" : undefined }}>
                        <Thing at={isManager && row ? () => router.replace(`/product/?id=${encodeURIComponent(l.id)}`) : null} label={`למוצר ${l.name}`}>
                        <div className={css.thumb}>
                          <ProductImage pictureLink={row?.picture_link ?? l.picture_link} name={l.name} rotation={row?.rotation_override ?? 0} imgStyle={{ mixBlendMode: "multiply" }} />
                        </div>
                        </Thing>
                        <div className={css.lineInfo} style={{ minWidth: ffCartDelete ? 160 : undefined }}>
                          <Thing at={isManager && row ? () => router.replace(`/product/?id=${encodeURIComponent(l.id)}`) : null}><div className={css.lineName}>{l.name}{isManager && row && <span className={css.lineGo}> לשינוי ←</span>}</div></Thing>
                          {kit ? <kit.LinePrice id={l.id} name={l.name} price={l.price} byHand={!!priceMap.get(l.id)?.under}
                            regular={row?.price === null || row?.price === undefined ? null : regularPrice(l.id, row.price, priceMap, discount)} />
                            : <div className={css.lineMeta}>{ils(l.price)} ליח׳</div>}
                          {kit && <kit.BoughtBefore id={l.id} name={l.name} price={l.price} inLine />}
                          {ffQty && lineStep > 1 && (
                            <div className={css.lineDesc}>{describeQuantity(lp, l.qty)}</div>
                          )}
                          {ffCartV2 && (
                            <div className={css.lineSum}>סה״כ: {ils(l.price * l.qty)}</div>
                          )}
                        </div>
                        <div className={css.lineCtrls} style={{ marginInlineStart: ffCartDelete ? "auto" : undefined }}>
                        <Stepper qty={l.qty} accent={tokens.accent} compact step={lineStep} label={l.name} typing={isManager}
                          onCommitTyped={ffQty ? changeLineQty : undefined}
                          onChange={press} />
                        {ffCartDelete ? (
                          <button
                            onClick={() => press(0)}
                            aria-label={`מחיקת ${l.name} מהעגלה`}
                            title={`מחיקת ${l.name} מהעגלה`}
                            className={css.delBtn}
                          >
                            🗑
                          </button>
                        ) : ffCartV2 ? (
                          <button onClick={() => press(0)} aria-label={`הסרת ${l.name} מהעגלה`}
                            className={css.removeBtn}>×</button>
                        ) : null}
                        </div>
                        {rounded === l.id && <div role="status" className={cx(css.qtyNote, css.lineNote)}>{roundedNote(lp, l.qty)}</div>}
                      </div>
                    );
                  })}
                </div>
                {kit && <kit.OrderPercent />}
                <div className={css.totals}>
                {!isManager && total}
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
                  {/* A manager types no number: the one of the customer goes along by itself. */}
                  {!isManager && <input aria-label="טלפון" data-autoupdate={error && typedPhone === null ? "ignore" : undefined} autoComplete="tel" placeholder="טלפון" value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} className={css.field} inputMode="tel" dir="ltr" style={{ textAlign: "right" }} />}
                  <textarea aria-label="הערה להזמנה (לא חובה)" placeholder="הערה להזמנה (לא חובה)" value={note} onChange={(e) => setNote(e.target.value, isManager)} rows={2} className={css.field} style={{ resize: "vertical" }} />
                </div>
                </fieldset>
                {/* Wave 5 (ff_min_order_vat_ui): minimum-order progress. The
                    track is a flex row, so the fill grows from the inline-start
                    (right, in RTL); capped at 100% once the minimum is met. */}
                {ffMinVat && minOrder > 0 && (
                  <div className={css.progress}>
                    <div className={css.progressLabel} style={{ color: cartTotal < minOrder ? tokens.body : "#1A7A4D" }}>
                      {cartTotal < minOrder ? `עוד ${ils(minOrder - cartTotal)} למינימום ההזמנה` : "הגעתם למינימום ההזמנה 🎉"}
                    </div>
                    <div role="progressbar" aria-label="התקדמות למינימום ההזמנה" aria-valuemin={0} aria-valuemax={minOrder} aria-valuenow={Math.round(Math.min(cartTotal, minOrder))}
                      className={css.progressTrack}>
                      <div className={css.progressFill} style={{ width: `${Math.min(100, (cartTotal / minOrder) * 100)}%`, transition: "width 0.3s ease" }} />
                    </div>
                  </div>
                )}
                {/* An order of a manager has 38 lines: the sum and the button stay in sight, and the number pad ends above them. */}
                {error && <div ref={alertRef} role="alert" className={css.alert}>{error}</div>}
                <div ref={isManager ? tellFoot : undefined} className={isManager ? css.foot : undefined} data-bottom-bar={isManager ? "" : undefined}>
                {isManager && total}
                {minOrder > 0 && cartTotal < minOrder ? (
                  <>
                    {ffMinVat ? (
                      // Wave 5: the progress bar above carries the message —
                      // the explanation shrinks to a quiet caption beside it.
                      <div className={css.minCaption}>
                        מינימום הזמנה: ₪{num(minOrder)} · חסרים עוד {ils(minOrder - cartTotal)}
                      </div>
                    ) : (
                      <div className={css.minWarn}>
                        מינימום הזמנה: ₪{num(minOrder)} · חסרים עוד {ils(minOrder - cartTotal)}
                      </div>
                    )}
                    <button disabled className={css.sendBtn} style={{ ...disabledBtn, width: "100%", padding: "0.95rem", fontSize: "0.88rem", marginTop: 0 }}>
                      שליחת הזמנה למנהל
                    </button>
                  </>
                ) : (
                  // Not before we know who he is: his name and his business go on the order.
                  <button onClick={send} disabled={submitting || loading || other === "rests" || (isManager && coming !== null)} data-autoupdate={submitting ? "wait" : undefined} className={cx(css.btnPrimary, css.sendBtn)}>
                    {submitting ? "שולח…" : loading ? "טוען…" : !isManager ? "שליחת הזמנה למנהל" : coming !== null ? "טוען את הלקוח…" : !forWhom ? "בחירת לקוח" : other ? NEW_SUM : "שליחת ההזמנה"}
                  </button>
                )}
                </div>
              </>
            )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
