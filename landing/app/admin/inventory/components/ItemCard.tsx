"use client";

// The item card: what was scanned, what Rivhit says, and the one big number
// the manager types. A re-scan of an already-counted item must be answered
// explicitly — "החלפת הכמות" or "הוספה לכמות" — so nothing is doubled silently.

import { useEffect, useRef, useState } from "react";
import ProductImage from "../../../components/ProductImage";
import { tokens } from "../../../../lib/ui";
import { featureFlags } from "../../../../lib/featureFlags";
import { categoryLabel, formatWhen, HIDDEN_ON_SITE_TEXT, parseCount, resolveTotal } from "../../../../lib/inventory";
import { fetchItemCost, fetchItemDetails, infoOf, type Line, type Product } from "./api";
import { formatCost } from "../../../../lib/staffAccess";
import Said from "./Said";
import { useQtyBurstGuard } from "./WedgeInput";
import { bigBtn, card, ERR, field, labelStyle, note, secondaryBtn, WARN } from "./styles";

export type SaveMode = "replace" | "add";
/** The height of the prices and the description, which come a moment after the item. */
const PRICES_PX = 110;

/** The product's category, and — for a product customers do not see
 *  (is_active = false, e.g. "ניגמרים") — a clear "hidden" badge. */
export function CategoryTag({ category, hidden }: { category: string | null | undefined; hidden?: boolean }) {
  return (
    <span style={{ display: "inline-flex", gap: "0.35rem", flexWrap: "wrap", alignItems: "center" }}>
      <span data-testid="inv-category" style={{ fontFamily: tokens.assistant, fontSize: "0.8rem", fontWeight: 700, color: tokens.body, background: tokens.surface, border: `1px solid ${tokens.border}`, borderRadius: 999, padding: "0.05rem 0.55rem" }}>
        {categoryLabel(category)}
      </span>
      {hidden && (
        <span data-testid="inv-hidden-badge" style={{ fontFamily: tokens.assistant, fontSize: "0.8rem", fontWeight: 800, color: "#fff", background: WARN, borderRadius: 999, padding: "0.05rem 0.55rem" }}>
          {HIDDEN_ON_SITE_TEXT}
        </span>
      )}
    </span>
  );
}

/** The same for a product that was just found: its category may still be on the way. */
export function ProductCategory({ p }: { p: Product }) {
  const info = infoOf(p.product_id);
  const known = !featureFlags.ff_staff_fast || p.category !== undefined || info !== undefined;
  return <CategoryTag category={known ? p.category ?? info?.category : "…"} hidden={p.is_active === false} />;
}

export default function ItemCard({
  product, existing, recount, qty, setQty, mode, setMode, saving, onSave, onCancel, onEdit, onBurst, onMissed,
  said = null, fresh = 0, canEdit = true, showCost = false,
}: {
  product: Product;
  existing: Line | null;
  /** A recount of a line whose Rivhit stock moved: replace only. */
  recount: boolean;
  qty: string;
  setQty: (v: string) => void;
  mode: SaveMode | null;
  setMode: (m: SaveMode) => void;
  saving: boolean;
  onSave: () => void;
  onCancel: () => void;
  onEdit: () => void;
  onBurst: (code: string, rest: string) => void;
  /** A scan with a pause in it landed in the quantity. */
  onMissed: () => void;
  /** What went wrong, or where the item was opened: said where he presses. */
  said?: { ok: boolean; text: string; retry?: () => void; retryLabel?: string } | null;
  /** Goes up when the item itself was changed: price and description are read again. */
  fresh?: number;
  /** "עריכת פריט" (staff.manage). */
  canEdit?: boolean;
  /** Cost price line (staff.cost). When false nothing is requested. */
  showCost?: boolean;
}) {
  const cardRef = useRef<HTMLElement | null>(null);
  const qtyRef = useRef<HTMLInputElement | null>(null);
  const saveRef = useRef<HTMLButtonElement | null>(null);
  /** Kept free under the button: who sees no prices needs no room for them. */
  const room = canEdit || showCost ? PRICES_PX : 12;

  // Autofocus + select the quantity whenever a different product opens. He reads the name of what he scanned, types and
  // presses the button. When that is not all on the screen, the card comes up to the header, and only as much further as
  // the button needs.
  useEffect(() => {
    const whole = cardRef.current;
    const el = qtyRef.current;
    const button = saveRef.current;
    if (!whole || !el || !button) return;
    el.focus({ preventScroll: true });
    el.select();
    const header = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--kt-header-h")) || 96;
    if (whole.getBoundingClientRect().top >= header && button.getBoundingClientRect().bottom + room <= window.innerHeight) return;
    whole.scrollIntoView({ block: "start" });
    button.scrollIntoView({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [product.product_id]);

  const onKeyDown = useQtyBurstGuard({
    getValue: () => qtyRef.current?.value ?? qty,
    setValue: setQty,
    onBurst,
    onMissed,
    onEnter: onSave,
  });

  const parsed = qty.trim() ? parseCount(qty) : null;
  const total = parsed?.ok && mode ? resolveTotal(mode, existing?.counted_qty, parsed.value) : null;
  /** Said under the field while he types. After he pressed the button the same words stand above it. */
  const wrong = parsed && !parsed.ok ? parsed.error : total && !total.ok ? total.error : null;
  const needChoice = !!existing && !recount && mode === null;
  const pack = Number(product.display_qty) > 1 ? Number(product.display_qty) : 0;
  // Every product of the shop has the unit "יחידה": "30 יחידה" is not a thing to say.
  const unit = !product.unit_name || ["יחידה", "יח'"].includes(product.unit_name) ? "יח׳" : product.unit_name;
  const codes = [product.sku, product.barcode].filter((c, i, a) => c && a.indexOf(c) === i) as string[];

  return (
    <section ref={cardRef} aria-label={`פריט: ${product.name}`} data-testid="inv-item-card" style={{ ...card, borderColor: "rgba(198,75,0,0.35)", boxShadow: "0 6px 20px rgba(26,23,48,0.07)", display: "grid", gap: "0.85rem" }}>
      <div style={{ display: "flex", gap: "0.85rem", alignItems: "flex-start" }}>
        <div data-testid="inv-item-photo" style={{ width: 112, height: 112, flex: "0 0 112px", borderRadius: 12, overflow: "hidden", background: tokens.surface }}>
          <ProductImage pictureLink={product.picture_link} name={product.name} width={480} rotation={product.rotation_override}
            imgStyle={{ width: "100%", height: "100%", objectFit: "contain" }} priority />
        </div>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontFamily: tokens.assistant, fontSize: "0.78rem", fontWeight: 700, color: tokens.dim }}>תיאור פריט</div>
          <h2 data-testid="inv-item-name" style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.15rem", color: tokens.text, margin: 0, lineHeight: 1.3, overflowWrap: "anywhere" }}>{product.name}</h2>
          <div style={{ fontFamily: tokens.assistant, fontSize: "0.88rem", color: tokens.body, marginTop: "0.25rem", overflowWrap: "anywhere" }}>
            {codes.length ? codes.map((c, i) => (
              <span key={c}>{i > 0 ? " · " : ""}{i === 0 ? "מק״ט " : "ברקוד "}<span dir="ltr">{c}</span></span>
            )) : "בלי ברקוד"}
          </div>
          <div style={{ marginTop: "0.3rem" }}>
            <ProductCategory p={product} />
          </div>
          <div style={{ fontFamily: tokens.assistant, fontSize: "0.92rem", color: tokens.text, marginTop: "0.35rem" }}>
            כמות רשומה ברווחית: <strong>{Number(product.stock_quantity ?? 0).toLocaleString("he-IL")}</strong>{" "}
            <span style={{ color: tokens.dim, fontSize: "0.8rem" }}>(נכון ל-{formatWhen(product.updated_at)})</span>
          </div>
          <PriceLines key={`${product.product_id}:${fresh}`} productId={product.product_id} showPrice={canEdit} showCost={showCost} />
          {pack > 0 && (
            <div style={{ fontFamily: tokens.assistant, fontSize: "0.88rem", color: WARN, marginTop: "0.2rem" }}>
              {product.display_name || "מארז"} = {pack.toLocaleString("he-IL")} יח׳ — סופרים ביחידות
            </div>
          )}
        </div>
      </div>

      {recount && (
        <p role="note" style={{ ...note, color: WARN }}>
          {existing && ["done", "no_change", "skipped"].includes(existing.sync_status)
            ? "ספירה חוזרת: הפריט כבר עודכן ברווחית בספירה הזאת. הזינו את מה שיש על המדף עכשיו — אחרי האישור יישלח לרווחית מסמך תיקון לפי הכמות החדשה."
            : "ספירה חוזרת: המלאי ברווחית השתנה מאז הספירה הקודמת. הזינו את מה שיש על המדף עכשיו — זה יחליף את הכמות הקודמת."}
        </p>
      )}

      {existing && !recount && (
        <div role="group" aria-label="הפריט כבר נספר — מה לעשות עם הכמות החדשה?" style={{ display: "grid", gap: "0.5rem", background: "rgba(180,83,9,0.06)", border: "1px solid rgba(180,83,9,0.3)", borderRadius: 12, padding: "0.7rem" }}>
          <div style={{ fontFamily: tokens.assistant, fontSize: "0.95rem", color: tokens.text }}>
            כבר נספר: <strong data-testid="inv-saved-qty">{existing.counted_qty.toLocaleString("he-IL")}</strong> {unit}
            <span style={{ color: tokens.dim, fontSize: "0.82rem" }}> · {formatWhen(existing.counted_at)}</span>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.5rem" }}>
            {(["replace", "add"] as const).map((m) => (
              <button key={m} type="button" aria-pressed={mode === m} onClick={() => { setMode(m); qtyRef.current?.focus(); }}
                style={{ ...secondaryBtn, borderRadius: 12, padding: "0.5rem", border: mode === m ? `2px solid ${tokens.accent}` : `1px solid ${tokens.border}`, background: mode === m ? "rgba(198,75,0,0.08)" : "#fff" }}>
                {m === "replace" ? "החלפת הכמות" : "הוספה לכמות"}
              </button>
            ))}
          </div>
          {mode === null && <span style={{ ...note, color: WARN }}>בחרו: להחליף את הכמות השמורה, או להוסיף אליה.</span>}
        </div>
      )}

      <label style={labelStyle}>
        {mode === "add" ? "כמות להוספה" : "כמות שנספרה"} ({unit})
        <input
          ref={qtyRef}
          data-testid="inv-qty"
          value={qty}
          // What is typed while it is being saved belongs to the next item: if the save fails, this one still holds its own number.
          onChange={(e) => { if (!saving) setQty(e.target.value); }}
          onKeyDown={onKeyDown}
          inputMode="numeric"
          pattern="[0-9]*"
          autoComplete="off"
          enterKeyHint="done"
          dir="ltr"
          aria-invalid={parsed ? !parsed.ok : undefined}
          aria-describedby="inv-qty-help"
          style={{ ...field, fontSize: "2rem", fontWeight: 800, textAlign: "center", minHeight: 64, fontFamily: tokens.rubik }}
        />
      </label>
      <div id="inv-qty-help" aria-live="polite" style={{ fontFamily: tokens.assistant, fontSize: "0.92rem", minHeight: "1.3em" }}>
        {wrong ? (wrong === said?.text ? null : <span style={{ color: ERR }}>{wrong}</span>)
          : mode === "add" && parsed?.ok && total?.ok ? (
            <span data-testid="inv-add-total" style={{ color: tokens.text }}>
              סה״כ אחרי השמירה: <span dir="ltr">{existing?.counted_qty.toLocaleString("he-IL")} + {parsed.value.toLocaleString("he-IL")}</span> = <strong>{total.value.toLocaleString("he-IL")}</strong>
            </span>
          ) : pack > 0 && parsed?.ok && parsed.value > 0 ? (
            <span style={{ color: tokens.dim }}>≈ {(parsed.value / pack).toLocaleString("he-IL", { maximumFractionDigits: 1 })} {product.display_name && product.display_name !== "מארז" ? product.display_name : parsed.value === pack ? "מארז" : "מארזים"}</span>
          ) : null}
      </div>

      {said && (
        <Said m={said}>
          {said.retry && <button type="button" onClick={said.retry} disabled={saving} style={{ ...secondaryBtn, minHeight: 44 }}>{said.retryLabel ?? "נסו שוב"}</button>}
        </Said>
      )}
      <button ref={saveRef} type="button" onClick={onSave} disabled={saving || needChoice} style={{ ...bigBtn(saving || needChoice), scrollMarginBottom: room }}>
        {saving ? "שומר…" : "שמור והמשך"}
      </button>
      <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
        <button type="button" onClick={onCancel} disabled={saving} style={{ ...secondaryBtn, flex: 1 }}>ביטול</button>
        {canEdit && <button type="button" onClick={onEdit} disabled={saving} style={{ ...secondaryBtn, flex: 1, color: tokens.body }}>עריכת פריט</button>}
      </div>
    </section>
  );
}

/** Sale price, cost price and the description — shown automatically when an
 *  item opens. Sale price + description come from inv_item_details (managers
 *  only); cost from inv_item_cost (staff.cost only). A level that may not see
 *  a value never requests it, and the line is simply absent. */
function PriceLines({ productId, showPrice, showCost }: { productId: string; showPrice: boolean; showCost: boolean }) {
  const [cost, setCost] = useState<string | null>(null);
  const [price, setPrice] = useState<string | null>(null);
  const [desc, setDesc] = useState("");
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let live = true;
    if (showCost) void fetchItemCost(productId).then((n) => { if (live) setCost(formatCost(n)); });
    if (showPrice) void fetchItemDetails(productId).then((d) => { if (live && d) { setPrice(formatCost(d.price)); setDesc(d.description.trim()); } });
    return () => { live = false; };
  }, [productId, showPrice, showCost]);
  const line = { fontFamily: tokens.assistant, fontSize: "0.92rem", color: tokens.text, marginTop: "0.2rem" } as const;
  if (!cost && !price && !desc) return null;
  return (
    <>
      {(price || cost) && (
        <div style={{ ...line, display: "flex", gap: "0 0.9rem", flexWrap: "wrap" }}>
          {price && <span data-testid="inv-price">מחיר מכירה: <strong dir="ltr">{price}</strong></span>}
          {cost && <span data-testid="inv-cost">מחיר עלות: <strong dir="ltr">{cost}</strong></span>}
        </div>
      )}
      {desc && (
        <button type="button" data-testid="inv-desc" onClick={() => setOpen((o) => !o)} aria-expanded={open}
          style={{ ...line, display: open ? "block" : "-webkit-box", WebkitLineClamp: open ? undefined : 2, WebkitBoxOrient: "vertical", overflow: "hidden",
            background: "none", border: "none", padding: 0, textAlign: "right", cursor: "pointer", color: tokens.body, fontSize: "0.86rem", overflowWrap: "anywhere" }}>
          תיאור מורחב: {desc}
        </button>
      )}
    </>
  );
}
