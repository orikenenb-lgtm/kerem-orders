"use client";

// /catalog: the list, the cart, and the product that is open.
//
// A product opens INSIDE this page. The list stays where it is, only hidden, so
// the way back is one frame and ends at the same card. As a page of its own a
// product cost 320-480 ms even with everything on the phone, and the list was made
// anew on the way back. /product/ stays for links, reloads and new tabs.

import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useRef, useState, type ComponentType, type MouseEvent } from "react";
import { useRouter } from "next/navigation";
import SiteFooter from "../components/SiteFooter";
import SiteHeader from "../components/SiteHeader";
import { useAuth } from "../../lib/auth";
import { whenIdle } from "../../lib/catalogQuery";
import { cameFromProductPage, clearCatalogReturn, readCatalogReturn, type CatalogReturn } from "../../lib/catalogReturn";
import { featureFlags } from "../../lib/featureFlags";
import { currentUid } from "../../lib/identity";
import { startOrder } from "../../lib/newOrder";
import { writeUrlCategory } from "../../lib/urlCategory";
import { leaveProducts, openProduct, opensHere, productHref, productInAddress, useOpenProduct } from "../product/address";
import type ProductViewType from "../product/ProductView";
import Browse, { hold, spotOf, type Spot } from "./Browse";
import CartDrawer, { type Placed, type Pushed } from "./CartDrawer";
import type { OpenCard } from "./ProductCard";
import css from "./catalog.module.css";
import { toLogin } from "../../lib/wanted";

/** The code of the product view: not part of the first load, but here before the
 *  first tap. null = still on its way. */
let ProductView: ComponentType<Parameters<typeof ProductViewType>[0]> | null = null;
let coming: Promise<void> | null = null;
const fetchProductView = () => (coming ??= import("../product/ProductView").then(
  (m) => { ProductView = m.default; },
  (e: unknown) => { coming = null; throw e; }, // no network, or gone since a deploy
));

/** The view he left, when he comes from a product page of its own. */
function readReturn(): CatalogReturn | null {
  if (typeof window === "undefined" || !(cameFromProductPage() || productInAddress() !== null)) return null;
  const r = readCatalogReturn();
  return r?.uid === currentUid() ? r : null;
}

/** For a manager: is it in Rivhit? He must never type an order twice because he was not told. */
function InRivhit({ pushed }: { pushed: Promise<Pushed> }) {
  const [r, setR] = useState<Pushed | null>(null);
  useEffect(() => { let live = true; void pushed.then((x) => { if (live) setR(x); }); return () => { live = false; }; }, [pushed]);
  return (
    <p role="status" className={css.placedText}>
      {!r ? "שולח לרווחית…"
        : r.doc ? <>✓ נכנסה לרווחית, הצעת מחיר <b dir="ltr">{r.doc}</b></>
        : r.problem ? `רווחית לא קיבלה את ההזמנה: ${r.problem}. היא מחכה לכם במסך ההזמנות.`
        : "רווחית לא עונה כרגע. ההזמנה שמורה ותיכנס לשם לבד. אין צורך להקליד אותה שוב."}
    </p>
  );
}

export default function Catalog() {
  const router = useRouter();
  const { session, loading } = useAuth();
  // "ended": he was in, so the sign-in page tells him why it is there and that his cart is kept.
  const wasIn = useRef(false);
  useEffect(() => {
    if (session) wasIn.current = true;
    else if (!loading) toLogin(router, wasIn.current ? "?ended=1" : "");
  }, [loading, session, router]);
  useEffect(() => { whenIdle(() => { void fetchProductView().catch(() => { /* asked again at the tap */ }); }); }, []);

  const [placed, setPlaced] = useState<Placed | null>(null);
  const [restored, setRestored] = useState(readReturn);
  const list = useRef<HTMLElement>(null);
  /** Where the card was that he opened. */
  const spot = useRef<Spot | null>(restored);
  const id = useOpenProduct(useCallback(() => {
    const next = productInAddress();
    if (next !== null && list.current && !list.current.hidden) spot.current = spotOf(next);
  }, []));
  const open = id !== null;
  // The back button after an order: to a product that was open in this page only the address changes, and "sent" would stay in front of it.
  const [was, setWas] = useState(id);
  if (was !== id) { setWas(id); setPlaced(null); }
  // Whoever does not see that the screen is another one hears it: the button he was on is gone.
  const titleBefore = useRef("");
  useLayoutEffect(() => {
    if (!placed && !titleBefore.current) return; // nothing was sent yet
    if (placed) titleBefore.current = document.title;
    document.title = placed ? document.title.replace(/^.*(?= — )/, "ההזמנה נשלחה") : titleBefore.current;
    if (!placed) titleBefore.current = "";
    document.getElementById("main-content")?.focus({ preventScroll: true });
  }, [placed]);
  // The footer is below the screen: the product does not wait for it.
  const footer = useDeferredValue(open);

  // After a reload the forward button leads to a product whose code is not here yet.
  const [, setArrived] = useState(false);
  useEffect(() => {
    if (open && !ProductView) void fetchProductView().then(() => setArrived(true), () => window.location.reload());
  }, [open]);

  const listTitle = useRef("");
  useLayoutEffect(() => {
    if (open) {
      listTitle.current = document.title;
      document.title = document.title.replace(/^.*(?= — )/, "פרטי מוצר"); // as on the route
      document.getElementById("main-content")?.focus({ preventScroll: true });
      return;
    }
    if (!listTitle.current) return; // nothing was open yet
    document.title = listTitle.current;
    clearCatalogReturn();
    // The list is drawn anew: for a moment nothing in it makes its entrance (catalog.module.css).
    const main = list.current;
    const still = (on: boolean) => { main?.toggleAttribute("data-back", on); };
    still(true);
    const timer = window.setTimeout(still, 1000, false);
    let free = () => {};
    if (spot.current) {
      document.querySelector<HTMLElement>(`[data-pid="${CSS.escape(spot.current.anchorId)}"] a`)?.focus({ preventScroll: true });
      free = hold(spot.current);
    }
    return () => { window.clearTimeout(timer); still(false); free(); };
  }, [open]);

  const onOpen = useCallback<OpenCard>((e, product) => {
    if (!opensHere(e)) return;
    e.preventDefault();
    const { href } = window.location;
    if (!featureFlags.ff_product_in_page) router.push(`/product/?id=${product}`);
    else if (ProductView) openProduct(product);
    else fetchProductView().then(
      () => { if (window.location.href === href) openProduct(product); },
      () => { if (window.location.href === href) window.location.assign(productHref(product)); },
    );
  }, [router]);
  const onBack = useCallback((e: MouseEvent) => {
    if (!opensHere(e)) return;
    e.preventDefault();
    leaveProducts();
  }, []);

  if (placed) {
    /** The next order of a manager begins with all products, and not in the category where the last one ended. */
    const next = () => { if (placed.forWhom) { writeUrlCategory("all"); setRestored(null); } setPlaced(null); };
    return (
      <>
        {/* "קטלוג" in the menu leads to the address he is already at. */}
        <div style={{ display: "contents" }} onClick={(e) => { if (opensHere(e) && (e.target as HTMLElement).closest('a[href$="/catalog/"], a[href$="/catalog"]')) next(); }}>
          <SiteHeader />
        </div>
        <main id="main-content" tabIndex={-1} aria-labelledby="kt-placed" className={css.placed} data-autoupdate="wait">
          <div className={css.placedCard}>
            <div aria-hidden="true" className={css.placedBand} />
            <div aria-hidden="true" className={css.placedIcon}>🎉</div>
            <h1 id="kt-placed" className={css.placedTitle}>{placed.forWhom ? "ההזמנה נשמרה!" : "ההזמנה נשלחה!"}</h1>
            <p className={css.placedText}>
              {placed.forWhom ? <>ההזמנה של <b>{placed.forWhom}</b> שמורה.</> : "ההזמנה התקבלה ונשלחה למנהל."} מספר הזמנה: <b dir="ltr" className={css.orderNo}>{placed.id.slice(0, 8)}</b>
            </p>
            {placed.pushed && <InRivhit pushed={placed.pushed} />}
            <div className={css.placedActions}>
              {/* A manager goes on to the next customer; a customer looks at what he sent. */}
              <button onClick={() => { next(); if (placed.forWhom) startOrder(); }} className={placed.forWhom ? css.btnPrimary : css.btnGhost}>להזמנה נוספת</button>
              {/* Only a manager's order has a customer: the page of the print is his. */}
              {placed.forWhom && <button onClick={() => router.push(`/admin/print/?order=${placed.id}`)} className={css.btnGhost}>🖨 הדפסה</button>}
              {placed.forWhom ? <button onClick={() => router.push("/admin")} className={css.btnGhost}>כל ההזמנות</button>
                : <button onClick={() => router.push("/account")} className={css.btnPrimary}>ההזמנות שלי</button>}
            </div>
          </div>
        </main>
      </>
    );
  }

  return (
    <>
      <SiteHeader />
      {open && (
        <>
          {ProductView ? <ProductView id={id} onBack={onBack} /> : <main id="main-content" tabIndex={-1} style={{ minHeight: "60vh" }} />}
          {footer && <SiteFooter />}
        </>
      )}
      {/* The key: what one typed is gone when somebody else signs in. Its button floats; for the keyboard it comes before hundreds of cards. */}
      <CartDrawer key={session?.user.id} away={open} setPlaced={setPlaced} />
      <main ref={list} id={open ? undefined : "main-content"} tabIndex={-1} hidden={open} className={css.main}>
        <Browse restored={restored} onOpen={onOpen} />
      </main>
    </>
  );
}
