"use client";

// One product, for a signed-in customer: photo, price, quantity, similar products.
//
// Everything comes from the catalogue that is already on this phone, so it opens
// in one frame. It is shown inside /catalog (app/catalog/Catalog.tsx) and by the
// route /product/ (page.tsx), and never waits for anything of its own.

import { useDeferredValue, useEffect, useMemo, useRef, useState, type ComponentType, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useManagerKit } from "../catalog/managerKit";
import { priceOf } from "../catalog/price";
import ProductImage from "../components/ProductImage";
import { useBigPhoto, type ShowPart } from "../components/useBigPhoto";
import { useAuth } from "../../lib/auth";
import { putInCart, useCartQty, wantCart } from "../../lib/cartStore";
import { refreshCatalog, type Catalog, type CatalogRow } from "../../lib/catalogStore";
import { featureFlags } from "../../lib/featureFlags";
import { gridColumns, useGridDensity } from "../../lib/gridDensity";
import { warmBigPhoto } from "../../lib/imageMirror";
import { useShopCatalog } from "../../lib/orderFor";
import { TWICE_MS, usePad } from "../../lib/pad";
import { regularPrice } from "../../lib/pricing";
import { MAX_UNITS, pluralPack, resolveQuantity, roundedNote, stepOf, typedQuantity } from "../../lib/quantity";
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

/** `cart`: the link promises the cart, so the catalogue opens with it. */
function ToCatalog({ onBack, cart, className, children }: Pick<Props, "onBack"> & { cart?: boolean; className: string; children: ReactNode }) {
  const go = (e: MouseEvent) => { if (cart && opensHere(e)) wantCart(); onBack?.(e); };
  // With the catalogue behind it there is nothing to load ahead.
  return <Link href="/catalog" onClick={go} prefetch={onBack ? false : undefined} className={className}>{children}</Link>;
}

export default function ProductView({ id, onBack }: Props) {
  const now = useShopCatalog();
  const { isManager } = useAuth();
  // On this page a manager takes a finished product off the shop (Staff, below). The list does not have it any more then,
  // and the page stays as it was, similar products and all: it goes on with the last list that had it.
  const [kept, setKept] = useState<{ id: string; c: Catalog } | null>(null);
  const c = kept?.id === id && !now.byId.has(id) ? kept.c : now;
  const p = c.byId.get(id);
  if (p) return <Details key={id} p={p} c={c} onBack={onBack} staff={isManager ? () => setKept({ id, c }) : undefined} />;
  // "Not found" is a fact only when the server has just said what there is.
  if (!id || (c.fresh && c.status === "ready")) {
    return (
      <main id="main-content" tabIndex={-1} className={ui.main}>
        <div className={ui.notFound}>
          <div className={ui.notFoundIcon} aria-hidden="true">🧸</div>
          <h1 className={ui.notFoundTitle}>המוצר לא נמצא</h1>
          <ToCatalog onBack={onBack} className={ui.primaryLink}>→ חזרה לקטלוג</ToCatalog>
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

/** The mouse at the left edge of the frame shows the left edge of the big photo. (From right to left the frame begins at the right: 0 is there.) */
const show: ShowPart = (f, x, y) => {
  const r = f.getBoundingClientRect();
  f.scrollTo({ left: ((x - r.left) / r.width - 1) * (f.scrollWidth - f.clientWidth), top: ((y - r.top) / r.height) * (f.scrollHeight - f.clientHeight), behavior: "instant" });
};
/** The big photo follows the mouse. A finger moves it by itself. */
const follow = (e: PointerEvent<HTMLDivElement>) => { if (e.pointerType === "mouse") show(e.currentTarget, e.clientX, e.clientY); };

/** The page ends above the bar with "add" (page.module.css), also when an answer makes that higher. */
const tellHeight = (dock: HTMLElement | null) => {
  if (!dock || typeof ResizeObserver === "undefined") return;
  const root = document.documentElement.style;
  const seen = new ResizeObserver(() => {
    // On a computer it is an ordinary part of the page.
    const h = getComputedStyle(dock).position === "fixed" ? Math.ceil(dock.getBoundingClientRect().height) : 0;
    root.setProperty("--kt-dock-h", `${h}px`);
  });
  seen.observe(dock);
  return () => { seen.disconnect(); root.removeProperty("--kt-dock-h"); };
};

/** The line of a manager. Nobody else downloads it. Its place is there from the start. */
function Staff({ p, onMoved }: { p: CatalogRow; onMoved: () => void }) {
  const [Line, setLine] = useState<ComponentType<{ product: CatalogRow; onMoved: () => void }> | null>(null);
  useEffect(() => { void import("../admin/components/FinishedLine").then((m) => setLine(() => m.default), () => { /* the page is whole without it */ }); }, []);
  return <div style={{ minHeight: 56 }}>{Line && <Line product={p} onMoved={onMoved} />}</div>;
}

function Details({ p, c, onBack, staff }: { p: CatalogRow; c: Catalog; onBack?: Props["onBack"]; staff?: () => void }) {
  const { vatIncluded } = useShopSettings();
  const product = { ...p, price: p.price ?? 0 };
  const step = ffQty ? stepOf(product) : 1;
  /** What of `n` can be bought: nothing, or whole packs and never less than one step. */
  const sold = (n: number) => { if (!(n > 0)) return 0; const x = Math.min(Math.max(n, step), MAX_UNITS); return ffQty ? resolveQuantity(product, x).units : x; };
  const dq = Math.floor(Number(p.display_qty) || 0);
  // Sold in packs: the same rule and the same words as on the card.
  const packName = ffQty && step > 1 && dq > 1 ? (p.display_name ?? "").trim() || "מארז" : null;
  // Nothing is chosen for him (docs/DECISIONS.md, D-035). What he chose stays, whatever the server sends meanwhile.
  const [qty, setQty] = useState(0);
  /** What he is typing. An erased field stays empty until he leaves it: when a number came back at once, 50 became 150. */
  const [draft, setDraft] = useState<string | null>(null);
  /** The number he typed was rounded up to whole packs. */
  const [rounded, setRounded] = useState(false);
  const [added, setAdded] = useState(0);
  const addedAt = useRef(-Infinity);
  const [frame, big, press] = useBigPhoto(show);
  const [missing, setMissing] = useState(false);
  useEffect(() => { document.title = `${p.name} — כרם טויס`; }, [p.name]);
  const { pays, list, special, byHand } = priceOf(p, c);
  const { discount } = c;
  // The button total reflects the quantity that will ACTUALLY be added: for
  // pack-sold products a typed number is rounded up to a whole pack, so preview
  // the resolved units, not the raw input. An empty field is nothing.
  const effectiveQty = sold(draft === null ? qty : Number(draft));
  const choose = (n: number, typed = 0) => { setQty(sold(n)); setDraft(null); setRounded(!!packName && typed > 0 && sold(n) !== typed); };
  /** Under the least that is sold there is only nothing: rounded up, "−" would never get below it. */
  const less = () => { const n = sold(effectiveQty - step); choose(n < effectiveQty ? n : 0); };
  const pad = usePad();
  const kit = useManagerKit(!!staff), has = useCartQty(p.id);
  // His neighbours in the list of names: under a watch other watches. The first eight of a category were the same under everything.
  const similar = useMemo(() => {
    if (!p.category) return NONE;
    const all = c.rows.filter((r) => r.category === p.category);
    const from = Math.max(0, Math.min(all.indexOf(p) - SIMILAR / 2, all.length - SIMILAR - 1));
    return all.slice(from, from + SIMILAR + 1).filter((r) => r !== p).slice(0, SIMILAR);
  }, [c.rows, p]);
  // Opened with a tap: they are below the screen, so the product comes first.
  const related = useDeferredValue(similar, onBack ? NONE : similar);

  const photo = (
    <ProductImage pictureLink={p.picture_link} name={p.name} width={900} rotation={p.rotation_override ?? 0} onMissing={setMissing}
      imgStyle={big ? undefined : { maxWidth: "100%", maxHeight: "100%", width: "auto", height: "auto" }}
      placeholderStyle={{ fontSize: "4rem", background: "none" }} />
  );

  return (
    <main id="main-content" tabIndex={-1} className={ui.main}>
      <nav aria-label="נתיב" className={ui.crumbs}>
        <ToCatalog onBack={onBack} className={ui.crumbLink}>הקטלוג</ToCatalog>
        {p.category ? <><span aria-hidden="true">›</span> <span>{p.category}</span></> : null}
      </nav>
      {staff && (kit
        ? <kit.UnitPrice id={p.id} price={pays} regular={p.price === null ? null : regularPrice(p.id, p.price, c.priceMap, c.discount)} byHand={byHand} />
        : <div aria-hidden="true" style={{ height: 74 }} />)}

      <div className={ui.layout}>
        {/* Fixed 1:1 box reserves the space before the image loads, so the
            details below don't jump when it arrives. */}
        <div className={ui.photoBox}>
          <div ref={frame} className={big ? `${ui.imageFrame} ${ui.imageBig}` : ui.imageFrame} onPointerMove={big ? follow : undefined}>
            {p.picture_link ? (
              <button type="button" onClick={press} disabled={missing && !big} aria-label={big ? "הקטנת התמונה" : missing ? undefined : "הגדלת התמונה"} className={ui.photoBtn}>
                {photo}
              </button>
            ) : photo}
          </div>
          {p.picture_link && (big || !missing) ? (
            <span aria-hidden="true" className={ui.photoHint}>{big ? "✕" : "🔍"}<span> {big ? "להקטנה" : "להגדלה"}</span></span>
          ) : null}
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
                  <span className={ui.badge} style={{ color: "#fff", background: "#1A7A4D" }}>{byHand ? "מחיר ידני" : "מחיר מיוחד"}</span>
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
            {packName && <div className={ui.pack}>{packName} = {num(dq)} יחידות, נמכר ב{pluralPack(packName, 2)} שלמים</div>}
          </div>

          {staff && (kit ? <kit.BoughtBefore id={p.id} name={p.name} price={pays} /> : <div aria-hidden="true" style={{ height: 48 }} />)}

          <div ref={tellHeight} data-pad-off="" className={ui.buyDock}>
          <div className={ui.buyRow}>
            <div className={ui.stepper}>
              <button type="button" aria-label="פחות" onClick={less} className={ui.stepBtn}>−</button>
              {/* As long as he did not change it, there is nothing to lose in a new build of the site (AutoUpdate). */}
              <input value={draft ?? effectiveQty} aria-label="כמות" data-autoupdate={draft === null && qty === 0 ? "ignore" : undefined}
                onFocus={staff ? () => { if (draft === null) setDraft(""); } : undefined} placeholder={staff ? "0" : undefined}
                onChange={(e) => { setRounded(false); setDraft(typedQuantity(e.target.value)); }}
                onBlur={() => { if (draft !== null) choose(Number(draft), Number(draft)); }}
                onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} {...(staff ? pad : { inputMode: "numeric" as const })} className={ui.qty} />
              <button type="button" aria-label="עוד" onClick={() => choose(effectiveQty + step)} className={ui.stepBtn}>+</button>
            </div>
            <button type="button" disabled={effectiveQty === 0} onClick={(e) => {
              // A manager types how many: the second tap of a double one is not another so many.
              if (staff && e.timeStamp - addedAt.current < TWICE_MS) return;
              addedAt.current = e.timeStamp;
              setAdded(putInCart(p, pays, (have) => have + effectiveQty).units);
            }} className={ui.addBtn}>
              {effectiveQty === 0 ? "בחרו כמות להוספה לעגלה"
                : <><span aria-hidden="true" className={ui.wideOnly}>🛒 </span>{staff ? "הוספה להזמנה" : <>הוספה לעגלה · <span className={ui.lineTotal}>{pays === null ? "" : ils(pays * effectiveQty)}</span></>}</>}
            </button>
          </div>
          {staff && has > 0 && added === 0 && <div className={ui.rounded}>כבר בהזמנה: {num(has)} יח׳. מה שתכתבו כאן יתווסף.</div>}
          {/* Below the button: whoever presses it right after typing must still hit it. */}
          {rounded && <div role="status" className={ui.rounded}>{roundedNote(product, qty)}</div>}

          {added > 0 && (
            <div role="status" className={ui.added}>
              <span>✓ נוסף לעגלה ({num(added)} בעגלה)</span>
              <ToCatalog cart onBack={onBack} className={ui.addedLink}>למעבר לעגלה<span className={ui.wideOnly}> ולסיום הזמנה</span> ←</ToCatalog>
            </div>
          )}
          </div>
          {staff && <Staff p={p} onMoved={staff} />}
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
                <ProductImage pictureLink={r.picture_link} name={r.name} rotation={r.rotation_override ?? 0} placeholderStyle={{ fontSize: "2.6rem", background: "none" }} />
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
