"use client";

// One product, for a signed-in customer: photo, price, quantity, similar products.
//
// Everything comes from the catalogue that is already on this phone, so it opens
// in one frame. It is shown inside /catalog (app/catalog/Catalog.tsx) and by the
// route /product/ (page.tsx), and never waits for anything of its own.

import { useDeferredValue, useMemo, useState, type MouseEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { priceOf } from "../catalog/price";
import ProductImage from "../components/ProductImage";
import { putInCart } from "../../lib/cartStore";
import { refreshCatalog, useCatalog, type Catalog, type CatalogRow } from "../../lib/catalogStore";
import { featureFlags } from "../../lib/featureFlags";
import { gridColumns, useGridDensity } from "../../lib/gridDensity";
import { warmBigPhoto } from "../../lib/imageMirror";
import { resolveQuantity, stepOf } from "../../lib/quantity";
import { useShopSettings } from "../../lib/siteSettings";
import { ils, num, tokens } from "../../lib/ui";
import { openProduct, opensHere, productHref } from "./address";
import ui from "./page.module.css";

const ffQty = featureFlags.ff_display_quantities;
const SIMILAR = 8;
const NONE: readonly CatalogRow[] = [];

/** `onBack`: the catalogue is behind this product, so a link to it goes back to
 *  where he left it. Without it (the route) the links are ordinary ones. */
type Props = { id: string; onBack?: (e: MouseEvent) => void };

function ToCatalog({ onBack, className, children }: Pick<Props, "onBack"> & { className: string; children: string }) {
  // With the catalogue behind it there is nothing to load ahead.
  return <Link href="/catalog" onClick={onBack} prefetch={onBack ? false : undefined} className={className}>{children}</Link>;
}

export default function ProductView({ id, onBack }: Props) {
  const c = useCatalog("member");
  const p = c.byId.get(id);
  if (p) return <Details key={id} p={p} c={c} onBack={onBack} />;
  // "Not found" is a fact only when the server has just said what there is.
  if (!id || (c.fresh && c.status === "ready")) {
    return (
      <main id="main-content" tabIndex={-1} className={ui.main}>
        <div className={ui.notFound}>
          <div className={ui.notFoundIcon} aria-hidden="true">🧸</div>
          <h1 className={ui.notFoundTitle}>המוצר לא נמצא</h1>
          <ToCatalog onBack={onBack} className={ui.primaryLink}>← חזרה לקטלוג</ToCatalog>
        </div>
      </main>
    );
  }
  if (c.status === "error" || c.offline) {
    return (
      <main id="main-content" tabIndex={-1} className={ui.main}>
        <div role="alert" className={ui.notFound}>
          <div className={ui.notFoundIcon} aria-hidden="true">📡</div>
          <p className={ui.failed}>טעינת הקטלוג נכשלה. בדקו את החיבור ונסו שוב.</p>
          <button type="button" onClick={() => void refreshCatalog("member", true)} className={ui.primaryLink}>נסו שוב</button>
        </div>
      </main>
    );
  }
  return <ProductFrame />;
}

/** The place of a product that is not known yet: the same boxes, still empty. */
export function ProductFrame() {
  return (
    <main id="main-content" tabIndex={-1} className={ui.main} aria-busy="true">
      <span role="status" className={ui.srOnly}>טוען…</span>
      <nav aria-label="נתיב" className={ui.crumbs}>
        <ToCatalog className={ui.crumbLink}>הקטלוג</ToCatalog>
      </nav>
      <div className={ui.layout} aria-hidden="true">
        <div className={ui.imageFrame} />
        <div className={`${ui.details} kt-skel`}>
          <span className={ui.skelPill} />
          <span className={ui.skelTitle} />
          <span className={ui.skelPrice} />
          <span className={ui.skelBuy} />
        </div>
      </div>
    </main>
  );
}

function Details({ p, c, onBack }: { p: CatalogRow; c: Catalog; onBack?: Props["onBack"] }) {
  const { vatIncluded } = useShopSettings();
  const step = ffQty ? stepOf({ ...p, price: p.price ?? 0 }) : 1;
  // What he chose stays, whatever the server sends meanwhile.
  const [qty, setQty] = useState(step);
  const [added, setAdded] = useState(0);
  const { pays, list, special } = priceOf(p, c);
  const { discount } = c;
  // The button total reflects the quantity that will ACTUALLY be added: for
  // pack-sold products a typed number is rounded up to a whole pack, so preview
  // the resolved units, not the raw input.
  const effectiveQty = ffQty ? resolveQuantity({ ...p, price: p.price ?? 0 }, qty).units : qty;
  const similar = useMemo(() => (p.category ? c.rows.filter((r) => r.category === p.category && r.id !== p.id).slice(0, SIMILAR) : NONE), [c.rows, p]);
  // Opened with a tap: they are below the screen, so the product comes first.
  const related = useDeferredValue(similar, onBack ? NONE : similar);

  return (
    <main id="main-content" tabIndex={-1} className={ui.main}>
      <nav aria-label="נתיב" className={ui.crumbs}>
        <ToCatalog onBack={onBack} className={ui.crumbLink}>הקטלוג</ToCatalog>
        {p.category ? <><span aria-hidden="true">›</span> <span>{p.category}</span></> : null}
      </nav>

      <div className={ui.layout}>
        {/* Fixed 1:1 box reserves the space before the image loads, so the
            details below don't jump when it arrives. */}
        <div className={ui.imageFrame}>
          <ProductImage pictureLink={p.picture_link} name={p.name} width={900} rotation={p.rotation_override ?? 0}
            imgStyle={{ maxWidth: "100%", maxHeight: "100%", width: "auto", height: "auto" }}
            placeholderStyle={{ fontSize: "4rem" }} />
        </div>

        <div className={ui.details}>
          {p.category ? <span className={ui.catPill}>{p.category}</span> : null}
          <h1 className={ui.title}>{p.name}</h1>
          <div className={ui.codes}>
            <span className={ui.code}>קוד: <span dir="ltr">{p.sku || "—"}</span></span>
            {p.barcode ? <span className={ui.code}>ברקוד: <span dir="ltr">{p.barcode}</span></span> : null}
          </div>

          <div className={ui.pricePanel}>
            <div className={ui.priceRow}>
              {/* A price set for this customer is already their price — no
                  discount badge on top of it (the discount is not applied). */}
              {pays === null ? (
                <span className={ui.price}>{"\u00a0"}</span>
              ) : special ? (
                <>
                  <span className={ui.price} style={{ color: "#1A7A4D" }}>{ils(pays)}</span>
                  <span className={ui.badge} style={{ color: "#fff", background: "#1A7A4D" }}>מחיר מיוחד</span>
                </>
              ) : discount > 0 ? (
                <>
                  <span className={ui.price} style={{ color: "#1A7A4D" }}>{ils(pays)}</span>
                  <s style={{ fontFamily: tokens.assistant, fontSize: "1rem", color: tokens.dim }}>{ils(list ?? 0)}</s>
                  <span className={ui.badge} style={{ color: "#1A7A4D", background: "var(--kp-mint, #D8F5EB)" }}>‎-{discount}%</span>
                </>
              ) : (
                <span className={ui.price} style={{ color: tokens.text }}>{ils(pays)}</span>
              )}
              <span className={ui.perUnit}>ליחידה{vatIncluded ? " · כולל מע״מ" : ""}</span>
            </div>
          </div>

          <div className={ui.buyRow}>
            <div className={ui.stepper}>
              <button type="button" aria-label="פחות" onClick={() => setQty((n) => Math.max(step, n - step))} className={ui.stepBtn}>−</button>
              {/* As long as he did not change it, there is nothing to lose in a new build of the site (AutoUpdate). */}
              <input value={qty} aria-label="כמות" data-autoupdate={qty === step ? "ignore" : undefined} onChange={(e) => { const n = parseInt(e.target.value.replace(/\D/g, ""), 10); setQty(Number.isFinite(n) && n > 0 ? n : step); }} inputMode="numeric"
                className={ui.qty} />
              <button type="button" aria-label="עוד" onClick={() => setQty((n) => n + step)} className={ui.stepBtn}>+</button>
            </div>
            <button type="button" onClick={() => setAdded(putInCart(p, pays, (have) => have + qty).units)} className={ui.addBtn}>
              🛒 הוספה לעגלה · <span className={ui.lineTotal}>{pays === null ? "" : ils(pays * effectiveQty)}</span>
            </button>
          </div>

          {added > 0 && (
            <div role="status" className={ui.added}>
              <span>✓ נוסף לעגלה ({num(added)} בעגלה)</span>
              <ToCatalog onBack={onBack} className={ui.addedLink}>למעבר לעגלה ולסיום הזמנה ←</ToCatalog>
            </div>
          )}
        </div>
      </div>

      {related.length > 0 && <Related rows={related} c={c} />}
    </main>
  );
}

function Related({ rows, c }: { rows: readonly CatalogRow[]; c: Catalog }) {
  const router = useRouter();
  // The "similar products" strip follows the same per-row choice the customer
  // made on the catalogue, so the two screens never disagree about density.
  const [density] = useGridDensity();
  const open = (e: MouseEvent, id: string) => {
    if (!opensHere(e)) return;
    e.preventDefault();
    if (featureFlags.ff_product_in_page) return openProduct(id);
    router.push(`/product/?id=${id}`);
    window.scrollTo({ top: 0, behavior: "instant" }); // the same route: Next leaves him where he is
  };
  return (
    <section className={ui.related} aria-labelledby="kt-related-title">
      <h2 id="kt-related-title" className={ui.relatedTitle}>מוצרים דומים</h2>
      <div data-density={density} className={ui.relGrid} style={{ gridTemplateColumns: gridColumns(density) }}>
        {rows.map((r) => {
          const { pays } = priceOf(r, c);
          return (
            <a key={r.id} href={productHref(r.id)} onClick={(e) => open(e, r.id)} onPointerDown={() => warmBigPhoto(r.picture_link, r.rotation_override)}
              className={`kt-card ${ui.relCard}`} style={{ boxShadow: tokens.shadowCard }}>
              <div className={ui.relFrame}>
                <ProductImage pictureLink={r.picture_link} name={r.name} rotation={r.rotation_override ?? 0} placeholderStyle={{ fontSize: "2.6rem" }} />
              </div>
              <div className={ui.relName}>{r.name}</div>
              <div className={ui.relPrice} style={{ color: c.discount > 0 ? "#1A7A4D" : tokens.text }}>{pays === null ? "\u00a0" : ils(pays)}</div>
            </a>
          );
        })}
      </div>
    </section>
  );
}
