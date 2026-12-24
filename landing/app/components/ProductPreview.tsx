"use client";

// The window with one product: /view, /prices and the catalogue that is made for
// one customer (/collection). It shows ONLY what those lists have: the photo, the
// name, the category and what the page says about the price. No code, no stock.

import { useEffect, useRef, useState, type ReactNode } from "react";
import ProductImage from "./ProductImage";
import { useBigPhoto } from "./useBigPhoto";
import { holdPage } from "../../lib/ui";
import ui from "./PublicCatalog.module.css";

export default function ProductPreview({ product, children, onClose }: {
  product: { name: string; category: string | null; picture_link: string; rotation_override: number | null };
  /** The price, where the page has one. */
  children?: ReactNode;
  onClose: () => void;
}) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const [frame, zoomed, press] = useBigPhoto();
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    closeBtnRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
        return;
      }
      // Focus trap: Tab cycles among the dialog's controls only.
      if (e.key === "Tab" && panelRef.current) {
        const focusables = panelRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href]'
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
        } else if (!panelRef.current.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    const letGo = holdPage();
    return () => {
      document.removeEventListener("keydown", onKey);
      letGo();
    };
  }, [onClose]);

  // zoom = request the wider 960 variant
  const photo = (
    <ProductImage pictureLink={product.picture_link} name={product.name} width={zoomed ? 960 : 480} rotation={product.rotation_override ?? 0} onMissing={setMissing} placeholderStyle={{ minHeight: 220 }} />
  );
  return (
    <div onClick={onClose} className={ui.backdrop}>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={product.name}
        onClick={(e) => e.stopPropagation()}
        className={zoomed ? `${ui.panel} ${ui.panelBig}` : ui.panel}
      >
        <div className={ui.panelTop}>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="סגירת התצוגה המקדימה"
            className={ui.closeBtn}
          >
            ✕
          </button>
        </div>

        <div ref={frame} className={zoomed ? `${ui.photo} ${ui.photoBig}` : ui.photo}>
          {product.picture_link ? (
            <button type="button" onClick={press} disabled={missing && !zoomed} aria-pressed={zoomed} aria-label={zoomed ? "הקטנת התמונה" : missing ? undefined : "הגדלת התמונה"} className={ui.photoBtn}>
              {photo}
            </button>
          ) : photo}
        </div>
        {product.picture_link && (zoomed || !missing) && (
          <p className={ui.hint}>
            {zoomed ? "לחיצה נוספת מקטינה חזרה" : "אפשר ללחוץ על התמונה להגדלה"}
          </p>
        )}

        <h2 className={ui.dialogTitle}>
          {product.name}
        </h2>
        {product.category && (
          <p className={ui.dialogCat}>
            קטגוריה: {product.category}
          </p>
        )}
        {children}
      </div>
    </div>
  );
}
