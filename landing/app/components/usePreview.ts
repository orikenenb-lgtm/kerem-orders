"use client";

import { useCallback, useEffect, useRef, useState } from "react";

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
