"use client";

// One product in the grid of /catalog.
//
// Hundreds of these can be on the page. So a card is drawn again only when
// something of its own changed: it gets a row that stays the same object until the
// server says otherwise, prices as plain numbers and a handler that never changes,
// and it reads only its own quantity from the cart.

import { memo, useEffect, useState, type MouseEvent } from "react";
import { flushSync } from "react-dom";
import ProductImage from "../components/ProductImage";
import { putInCart, useCartQty } from "../../lib/cartStore";
import type { CatalogRow } from "../../lib/catalogStore";
import { featureFlags } from "../../lib/featureFlags";
import { warmBigPhoto } from "../../lib/imageMirror";
import { cartonInName, describeQuantity, pluralPack, resolveQuantity, roundedNote, stepOf } from "../../lib/quantity";
import { ils, num, tokens } from "../../lib/ui";
import { productHref } from "../product/address";
import type { Kit } from "./managerKit";
import type { Price } from "./price";
import Stepper from "./Stepper";
import css from "./catalog.module.css";

const ffQty = featureFlags.ff_display_quantities;
// 3B wave 1: redesigned product card (neutral frame, room for a 2-line name, barcode||sku).
const ffCardV2 = featureFlags.ff_card_v2;
// 3B wave 2: at-a-glance "in cart" state (corner badge + green ring).
const ffCardIncart = featureFlags.ff_card_incart;
const ffMotion = featureFlags.ff_micro_motion;

// Pastel tints rotated across the product image frames. Presentation only.
const FRAME_TINTS = [css.frameLav, css.frameMint, css.frameSky, css.framePeach, css.framePink];
// The first cards' photos load immediately and first (ProductImage priority):
// they are on the opening screen — or the first row just under the search and
// categories on a phone. All later photos load lazily as they come near.
const PRIORITY_IMAGES = 6;
/** From here on the browser may skip a card that is far from the screen. */
const FAR = 12;

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");
/** Tapping a card. The card knows which product; what happens then is the page's. */
export type OpenCard = (e: MouseEvent<HTMLElement>, id: string) => void;

/** The last quantity that was rounded up to whole packs, until the next quantity. After "הבא" on the number pad its card is gone
 *  from the screen, and the search says it (Browse.tsx). */
let rounded: { name: string; units: number } | null = null;
export const lastRounded = () => rounded;
/** So long a manager's note covers the photo. */
const NOTE_MS = 7000;

const ProductCard = memo(function ProductCard({ row, place, pays, list, special, byHand, discount, onOpen, typing, kit, regular = null }: Price & {
  row: CatalogRow;
  /** Its number in the grid, from 0. */
  place: number;
  discount: number;
  onOpen: OpenCard;
  /** A manager writes an order: "הוספה" opens an empty field with the keys for numbers. For a customer one press adds one step. */
  typing?: boolean;
  /** What only a manager has on a card (managerKit.ts): a price that he can change, and what the customer bought before. */
  kit?: Kit | null;
  /** The price without the one that was set by hand. */
  regular?: number | null;
}) {
  const qty = useCartQty(row.id);
  const [opened, setOpened] = useState(false);
  // Transient "we rounded your quantity" note.
  const [note, setNote] = useState("");
  useEffect(() => {
    if (!note || !typing) return;
    const t = setTimeout(setNote, NOTE_MS, "");
    return () => clearTimeout(t);
  }, [note, typing]);
  const p = { ...row, price: row.price ?? 0 };
  const step = ffQty ? stepOf(p) : 1;
  const dq = Math.floor(Number(p.display_qty) || 0);
  const displaySold = ffQty && step > 1 && dq > 1;
  const packName = (p.display_name || "מארז").trim() || "מארז";
  const accent = tokens.rainbowColors[place % tokens.rainbowColors.length];

  const setQty = (want: number) => {
    setOpened(false);
    const { units, wasAdjusted } = putInCart(row, pays, () => want);
    rounded = wasAdjusted && units > 0 && dq > 1 ? { name: p.name, units } : null;
    setNote(rounded ? roundedNote(p, units) : "");
  };

  // The DB carton_qty wins; the name-parse stays as fallback.
  const dbCarton = ffQty ? Math.floor(Number(p.carton_qty) || 0) : 0;
  // A manager has the last purchase in the place of the carton.
  const carton = typing ? null : dbCarton >= 2 ? dbCarton : cartonInName(p.name);
  // What the button will ACTUALLY put in the cart. A carton is not always a
  // whole number of packs — e.g. a carton of 100 on a product sold in packs of
  // 8 — and the cart rounds up to the next whole pack. Label the real number.
  const cartonUnits = carton ? (ffQty ? resolveQuantity(p, carton).units : carton) : null;
  const perUnit = displaySold ? <span className={css.perUnit}> ליחידה</span> : null;
  const link = {
    href: productHref(p.id),
    onClick: (e: MouseEvent<HTMLElement>) => onOpen(e, p.id),
    onPointerDown: () => warmBigPhoto(p.picture_link, p.rotation_override),
  };

  /** Its place is kept while it is on its way. */
  const before = typing && (kit ? <kit.BoughtBefore id={p.id} name={p.name} price={pays} /> : <div aria-hidden="true" className={css.beforeWait} />);

  const photo = (
    <>
      {ffCardIncart && qty > 0 && (
        <span aria-hidden="true" className={css.badgeIn}>
          ✓ בעגלה · {num(qty)}
        </span>
      )}
      <span className={css.frameImg}>
        <ProductImage pictureLink={p.picture_link} name={p.name} rotation={p.rotation_override ?? 0} priority={place < PRIORITY_IMAGES} placeholderStyle={{ background: "none" }} />
      </span>
    </>
  );
  const tint = cx(css.frame, FRAME_TINTS[place % FRAME_TINTS.length]);
  // "72 יח" stays in one piece: cut in the middle it said 2.
  const title = <h3 className={css.name} style={{ minHeight: ffCardV2 ? "2.6em" : "2.3em", WebkitLineClamp: 3 }} title={p.name}>{p.name.replace(/(\d) +(?=יח)/g, "$1\u00a0")}</h3>;

  return (
    <div data-pid={p.id} className={cx(ffMotion ? "kt-card kt-press" : "kt-card", css.card, place >= FAR && css.far)} style={{ borderTop: ffCardV2 ? undefined : `3px solid ${accent}`, boxShadow: ffCardIncart && qty > 0 ? `0 0 0 2px #1A7A4D inset, ${tokens.shadowCard}` : tokens.shadowCard }}>
      {/* No stock badge: quantities in Rivhit are not maintained reliably (new
          items arrive as 0), so an automatic "אזל מהמלאי" label mislabels
          products that ARE in stock. */}
      {/* Uniform frame: square in every column width (aspectRatio, not a fixed
          height), contain (no cropping/stretching), small inner padding, a very
          light pastel backdrop (the photo multiplies onto it, so a white studio
          background takes the tint instead of reading as a box). */}
      {/* A manager holds the tablet and touches the photos all the time: only the button in the corner opens the product (D-044). */}
      {typing ? (
        <div className={tint}>
          {photo}<a {...link} aria-label={`פרטים על ${p.name}`} className={css.openBtn}>פרטים <span aria-hidden="true">›</span></a>
          {/* Over the photo: as a line of its own it pushed the next button away from under his finger. */}
          {note && <div role="status" className={cx(css.qtyNote, css.noteOver)}>{note}</div>}
        </div>
      ) : (
        <a {...link} aria-label={`פרטים על ${p.name}`} className={tint}>{photo}</a>
      )}
        {/* Clamped to keep every card the same height. Rivhit names run long, and
            one long name stretched its card to 453px against 300px for its
            neighbours — which stretches the whole grid row. title keeps the full
            name one hover away; the product page always shows it. ff_card_v2 keeps
            room for two lines; a third comes only where a name needs it: with two,
            every fourth name lost its end on a computer, and that is where the
            carton is. */}
      {typing ? title : <a {...link} className={css.nameLink}>{title}</a>}
      {/* ff_card_v2: prefer the barcode, fall back to sku — the same rule the
          Excel export uses. Today every active product's barcode is empty and the
          EAN lives in sku. */}
      <div className={css.sku}>קוד: <span dir="ltr" className={css.skuCode}>{(ffCardV2 ? (p.barcode || p.sku) : p.sku) || "—"}</span></div>
      {displaySold && (
        <div className={css.pack}>
          {packName} = {num(dq)} יחידות
        </div>
      )}
      {/* The price is ALWAYS per unit — the owner's explicit decision. Pack-sold
          products keep the "מארז = N יחידות" line above and the "סה״כ: …" summary
          once a quantity is chosen, so the buyer still sees what one press adds
          and what it costs — but the headline number is the unit price, labelled
          ליחידה so it cannot be misread as the pack's.
          A price the manager set for THIS customer replaces the discount
          presentation entirely: the discount is not applied on top of it. */}
      {kit && pays !== null ? <kit.CardPrice id={p.id} name={p.name} price={pays} regular={regular} byHand={byHand} list={list} discount={discount} special={special} /> : <div className={css.priceRow}>
        {pays === null ? (
          <span className={css.price}>{"\u00a0"}</span>
        ) : special ? (
          <>
            <span className={cx(css.price, css.priceGood)}>{ils(pays)}{perUnit}</span>
            <span className={css.priceBadge}>{byHand ? "מחיר ידני" : "מחיר מיוחד"}</span>
          </>
        ) : discount > 0 ? (
          <>
            <span className={cx(css.price, css.priceGood)}>{ils(pays)}{perUnit}</span>
            <s className={css.priceWas}>{ils(list ?? 0)}</s>
            <span className={css.priceBadge}>‎-{discount}%</span>
          </>
        ) : (
          <span className={css.price}>{ils(pays)}{perUnit}</span>
        )}
      </div>}
      {qty === 0 && !opened ? (
        <>
          <div className={css.actions}>
            {/* One press adds one whole step. The names are for whoever hears hundreds of these buttons one after the other. */}
            <button onClick={() => { if (typing && ffQty) flushSync(() => setOpened(true)); else setQty(step); }} aria-label={`הוספה לעגלה — ${p.name}`} className={cx(css.btnPrimary, css.addBtn)}>הוספה</button>
            {carton && cartonUnits && (
              <button
                onClick={() => setQty(cartonUnits)}
                aria-label={`קרטון (${num(cartonUnits)}) — ${p.name}`}
                title={
                  cartonUnits === carton
                    ? `הוספת קרטון של ${num(carton)} יחידות`
                    : `קרטון = ${num(carton)} יחידות, והמוצר נמכר ב${pluralPack(packName, 2)} שלמים — יתווספו ${num(cartonUnits)} יחידות`
                }
                // No whiteSpace:nowrap: in the 136px column of a 320px phone the
                // text may take two lines, or the page grows wider than the screen.
                className={cx(css.btnSoft, css.cartonBtn)}>
                📦 קרטון ({num(cartonUnits)})
              </button>
            )}
          </div>
          {/* For a manager one press opens an empty field, and the line above says how many a pack has. */}
          {displaySold && !typing && (
            <div className={css.hint}>
              {"\u200e+1 "}{packName}
            </div>
          )}
          {before}
        </>
      ) : (
        // Mounting this block IS the add confirmation: it replaces the "הוספה"
        // button on the same render that stored the line, and its CSS entrance
        // (with the in-cart badge above) is the only feedback.
        <div className={css.inCart}>
          <Stepper qty={qty} onChange={setQty} accent={tokens.accent} step={step} label={p.name} typing={typing} onLeft={qty === 0 ? () => setOpened(false) : undefined}
            onCommitTyped={ffQty ? setQty : undefined} />
          {displaySold && (
            <div className={css.lineTotal}>
              {qty > 0 ? <>סה״כ: {describeQuantity(p, qty)}</> : " "}
            </div>
          )}
          {carton && cartonUnits && (
            <button onClick={() => setQty(qty + cartonUnits)} aria-label={`+ קרטון (${num(cartonUnits)}) — ${p.name}`}
              className={cx(css.btnGhost, css.cartonMore)}>
              📦 ‎+ קרטון ({num(cartonUnits)})
            </button>
          )}
          {before}
          {/* Last: above the carton button it pushed it away from the finger that came straight from the field, and the press was lost. */}
          {ffQty && note && !typing && (
            <div role="status" className={css.qtyNote}>
              {note}
            </div>
          )}
        </div>
      )}
    </div>
  );
});

export default ProductCard;
