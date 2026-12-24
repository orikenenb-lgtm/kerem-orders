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
import { leaveProducts, openProduct, opensHere, productHref, productInAddress, useOpenProduct } from "../product/address";
import type ProductViewType from "../product/ProductView";
import Browse, { hold, spotOf, type Spot } from "./Browse";
import CartDrawer from "./CartDrawer";
import type { OpenCard } from "./ProductCard";
import css from "./catalog.module.css";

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

export default function Catalog() {
  const router = useRouter();
  const { session, loading } = useAuth();
  useEffect(() => {
    if (!loading && !session) router.replace("/login");
  }, [loading, session, router]);
  useEffect(() => { whenIdle(() => { void fetchProductView().catch(() => { /* asked again at the tap */ }); }); }, []);

  const [placed, setPlaced] = useState<string | null>(null);
  const [restored] = useState(readReturn);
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
    return (
      <>
        <SiteHeader />
        <main id="main-content" tabIndex={-1} className={css.placed} data-autoupdate="wait">
          <div className={css.placedCard}>
            <div aria-hidden="true" className={css.placedBand} />
            <div aria-hidden="true" className={css.placedIcon}>🎉</div>
            <h1 className={css.placedTitle}>ההזמנה נשלחה!</h1>
            <p className={css.placedText}>
              ההזמנה התקבלה ונשלחה למנהל. מספר הזמנה: <b dir="ltr" className={css.orderNo}>{placed.slice(0, 8)}</b>
            </p>
            <div className={css.placedActions}>
              <button onClick={() => setPlaced(null)} className={css.btnGhost}>להזמנה נוספת</button>
              <button onClick={() => router.push("/account")} className={css.btnPrimary}>ההזמנות שלי</button>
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
      <main ref={list} id={open ? undefined : "main-content"} tabIndex={-1} hidden={open} className={css.main}>
        <Browse restored={restored} onOpen={onOpen} />
      </main>
      {/* The key: what one typed is gone when somebody else signs in. */}
      <CartDrawer key={session?.user.id} away={open} setPlaced={setPlaced} />
    </>
  );
}
