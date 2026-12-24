"use client";

// The window with one product: /view, /prices and the catalogue that is made for
// one customer (/collection). It shows ONLY what those lists have: the photo, the
// name, the category and what the page says about the price. No code, no stock.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import ProductImage from "./ProductImage";
import { holdPage } from "../../lib/ui";
import ui from "./PublicCatalog.module.css";

const onTop = () => !!(window.history.state as { ktPreview?: unknown } | null)?.ktPreview;

/** [the open product, open, close]. An open product is a step of its own in the
 *  history, so the phone's back button closes it. Without that it led out of the list,
 *  and whoever came from a link in WhatsApp was back in WhatsApp. */
export function usePreview<P>(): [P | null, (product: P, opener: HTMLElement) => void, () => void] {
  const [open, setOpen] = useState<P | null>(null);
  /** The last one: the forward button shows it again, and the focus goes back to its card. */
  const last = useRef<{ product: P; opener: HTMLElement } | null>(null);
  const shut = useCallback(() => {
    setOpen(null);
    // Without the scroll: the browser would push a card that is half on the screen all the way in.
    last.current?.opener.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (onTop()) window.history.back(); // the page was loaded again while a product was open
    const look = () => {
      if (!onTop()) shut();
      else if (last.current) setOpen(last.current.product);
    };
    window.addEventListener("popstate", look);
    return () => window.removeEventListener("popstate", look);
  }, [shut]);
  const show = useCallback((product: P, opener: HTMLElement) => {
    last.current = { product, opener };
    window.history.pushState({ ktPreview: 1 }, "");
    setOpen(product);
  }, []);
  const close = useCallback(() => {
    shut();
    if (onTop()) window.history.back();
  }, [shut]);
  return [open, show, close];
}

export default function ProductPreview({ product, children, onClose }: {
  product: { name: string; category: string | null; picture_link: string; rotation_override: number | null };
  /** The price, where the page has one. */
  children?: ReactNode;
  onClose: () => void;
}) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  // A press on the photo makes it twice as big (the styles say how), to be moved
  // around in its frame. The phone's own pinch keeps working: nothing is hijacked.
  const [zoomed, setZoomed] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const f = frame.current;
    if (!zoomed || !f) return;
    // From the middle, where the toy is.
    const [all, seen] = [f.children[0], f].map((e) => e.getBoundingClientRect());
    f.scrollBy({ left: all.left + all.width / 2 - seen.left - seen.width / 2, top: (all.height - seen.height) / 2, behavior: "instant" });
  }, [zoomed]);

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
    <ProductImage pictureLink={product.picture_link} name={product.name} width={zoomed ? 960 : 480} rotation={product.rotation_override ?? 0} placeholderStyle={{ minHeight: 220 }} />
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
            <button type="button" onClick={() => setZoomed((z) => !z)} aria-pressed={zoomed} aria-label={zoomed ? "הקטנת התמונה" : "הגדלת התמונה"} className={ui.photoBtn}>
              {photo}
            </button>
          ) : photo}
        </div>
        {product.picture_link && (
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
