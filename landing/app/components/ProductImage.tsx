"use client";

import { tokens } from "../../lib/ui";

// THE product image. Every screen that shows a product photo renders this
// component, so the whole site shares ONE fallback chain (lib/imageFallback.ts):
//
//   [static copy] → proxy → single delayed proxy retry → direct HTTPS original → placeholder
//
// The static copy (lib/imageMirror.ts) is tried first only when the deploy
// actually shipped one for this photo; if it fails to load, the chain above
// starts immediately, so it can only make a photo faster, never lose it.
//
// A BIG photo (wider than 480) starts as its small static copy, which the phone
// usually has already from the card: there is a picture at once. The big one is
// loaded and decoded aside and then takes its place in the same <img>, in one
// step. While the small one is on the screen there is no placeholder and no 3 MB
// original.
//
// Guarantees:
//   * bounded: at most 4 network attempts per photo (static copy, proxy, proxy
//     retry, original; a big one has its small copy on top), never a retry loop;
//   * the retry timer is cleared on unmount;
//   * everything starts over when the product (or variant) changes;
//   * the placeholder is accessible (role="img" + Hebrew label);
//   * customers never see technical error details: screens that need them
//     (the admin fixing screens) read the machine state via onStatus.

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { preload } from "react-dom";
import { featureFlags } from "../../lib/featureFlags";
import {
  ATTEMPT_DIRECT,
  ATTEMPT_PROXY,
  directTurn,
  reduceError,
  srcForAttempt,
  stageOf,
  type FallbackStage,
} from "../../lib/imageFallback";
import { MIRROR_WIDTH, mirrorSrc } from "../../lib/imageMirror";

export type ProductImageStatus = {
  phase: "loading" | "loaded" | "failed";
  /** Which stage the chain is on / died on — for manager diagnostics only. */
  stage: FallbackStage;
};

type Progress = {
  /** The photo this is about. */
  id: string;
  attempt: number;
  phase: ProductImageStatus["phase"];
  /** The static copy did not load. */
  noStatic: boolean;
  /** The small copy under a big photo did not load. */
  noSmall: boolean;
  /** The small copy has fewer than 480 pixels both ways: the original has no more. */
  tiny: boolean;
  /** The address of the big photo that is loaded and decoded. */
  sharp: string;
};
const start = (id: string): Progress => ({ id, attempt: ATTEMPT_PROXY, phase: "loading", noStatic: false, noSmall: false, tiny: false, sharp: "" });

export default function ProductImage({
  pictureLink,
  name,
  width = MIRROR_WIDTH,
  rotation = 0,
  imgStyle,
  placeholderStyle,
  onStatus,
  onMissing,
  retryKey = 0,
  priority = false,
}: {
  pictureLink: string | null | undefined;
  /** Product name — becomes the alt text. */
  name: string;
  /** Pixels: 480 for a card, 900 or 960 for the big photo of one product. No
   *  other numbers: each is a variant of its own at the proxy. */
  width?: number;
  /** Saved server-side rotation (products.rotation_override). */
  rotation?: number | null;
  /** Styling for the <img> itself (object-fit, transforms…). */
  imgStyle?: React.CSSProperties;
  placeholderStyle?: React.CSSProperties;
  /** Manager screens subscribe here to disable controls / show the failure stage. */
  onStatus?: (s: ProductImageStatus) => void;
  /** Does "אין תמונה" stand in the place of the photo? (Told on every change; the copies are used as always.) */
  onMissing?: (missing: boolean) => void;
  /** Bump to restart the whole chain (the admin "נסה שוב" button). */
  retryKey?: number;
  /** One of the first cards of a grid — on screen (or just below it) the
   *  moment the page opens: load it right away, ahead of the rest, instead of
   *  waiting for the lazy-loading pass. Every other card photo stays lazy. */
  priority?: boolean;
}) {
  const link = pictureLink || "";
  const rot = rotation ?? 0;
  const big = featureFlags.ff_fast_photos && width > MIRROR_WIDTH;

  // Another photo (or a manual retry) starts over. While rendering and not in
  // an effect, so nothing of the previous photo is ever drawn.
  const id = `${link} ${width} ${rot} ${retryKey}`;
  const [state, setState] = useState(() => start(id));
  if (state.id !== id) setState(start(id));
  const { attempt, phase } = state;
  /** News about an earlier photo comes too late and is dropped. */
  const report = (news: Partial<Progress>) => setState((s) => (s.id === id ? { ...s, ...news } : s));

  // Not on the manager's photo screens (they pass onStatus): they must always
  // judge the LIVE photo from Rivhit, never a copy made at the last deploy.
  const staticSrc = onStatus || state.noStatic ? "" : mirrorSrc(link, width, rot);
  const small = onStatus || state.noSmall || !big ? "" : mirrorSrc(link, MIRROR_WIDTH, rot);
  const src = staticSrc || srcForAttempt(link, attempt, width, rot);
  const shown = small && state.sharp !== src ? small : src;
  const failed = !small && (!src || phase === "failed");

  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), [id]);

  const next = () => {
    // The static copy failed: go straight to the existing chain (no delay —
    // the proxy has not been tried yet). One extra attempt at most.
    if (staticSrc) return report({ noStatic: true });
    // The whole decision is pure (and unit-tested in lib/imageFallback.ts);
    // this only arms the single timer or flips to the terminal state.
    const decision = reduceError(attempt, link, width, rot);
    if (decision.type === "fail") return report({ attempt: decision.attempt, phase: "failed" });
    if (small && decision.attempt === ATTEMPT_DIRECT) return report({ phase: "failed" });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => report({ attempt: decision.attempt }), decision.delayMs);
  };
  const onError = () => (shown === src ? next() : report({ noSmall: true, phase: "loading" }));
  const onLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const { naturalWidth, naturalHeight } = e.currentTarget;
    report(shown === src ? { phase: "loaded" } : { tiny: Math.max(naturalWidth, naturalHeight) < MIRROR_WIDTH });
  };

  // The big photo that is still on its way behind the small one.
  const coming = shown !== src && phase !== "failed" ? src : "";
  const onArrival = useEffectEvent((ok: boolean) => (ok ? report({ sharp: src, phase: "loaded" }) : next()));
  useEffect(() => {
    if (!coming) return;
    let wanted = true;
    const img = new Image();
    img.fetchPriority = "high";
    img.onload = () => void img.decode().catch(() => {}).then(() => { if (wanted) onArrival(true); });
    img.onerror = () => { if (wanted) onArrival(false); };
    img.src = coming;
    return () => { wanted = false; };
  }, [coming, attempt]);
  // In an exported page (/p/) the browser starts it before the code arrives.
  if (typeof window === "undefined" && coming && staticSrc) preload(coming, { as: "image" });

  const element = useRef<HTMLImageElement>(null);
  const onHydrated = useEffectEvent(() => { if (element.current?.complete && !element.current.naturalWidth) onError(); });
  useEffect(() => {
    // Exported pages show photos before the code arrives. A photo that failed
    // before that told nobody, and Safari does not repeat the event.
    onHydrated();
  }, []);

  // A hole in the connection is not "no photo": back online, a photo that was given up starts over.
  useEffect(() => {
    if (phase !== "failed") return;
    const again = () => setState(start(id));
    window.addEventListener("online", again, { once: true });
    return () => window.removeEventListener("online", again);
  }, [phase, id]);

  // Keep the parent informed without making the callback a render dependency.
  const tell = useEffectEvent(() => {
    onStatus?.({ phase: failed ? "failed" : phase, stage: stageOf(attempt, link) });
    onMissing?.(failed);
  });
  useEffect(() => { tell(); }, [failed, phase, attempt, link]);

  if (failed) {
    // Own the placeholder here rather than inheriting a font-size from whatever
    // card happens to wrap us. Two call sites set 2.6rem and two set nothing, so
    // the same "no image" state rendered as a 42px teddy on one screen and a
    // 16px speck floating in a 327px white square on another. Rivhit photos do
    // fail, so this is a state customers really see.
    return (
      <span
        role="img"
        aria-label="תמונת המוצר אינה זמינה"
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: "0.35rem",
          width: "100%",
          height: "100%",
          background: tokens.surface,
          color: tokens.dim,
          fontSize: "clamp(1.8rem, 24%, 3.25rem)",
          lineHeight: 1,
          ...placeholderStyle,
        }}
      >
        <span aria-hidden="true">🧸</span>
        <span aria-hidden="true" style={{ fontFamily: tokens.assistant, fontSize: "0.72rem", lineHeight: 1.2 }}>
          אין תמונה
        </span>
      </span>
    );
  }

  // Copies and proxy photos are turned already; the direct original is not, so
  // the same turn is made in CSS (composed BEFORE any caller transform;
  // quarter/odd turns shrink to stay inside the frame, like the admin preview).
  const turn = shown === src && !staticSrc && attempt === ATTEMPT_DIRECT ? directTurn(rot) : 0;
  const directRotate = turn ? `rotate(${turn}deg) scale(${turn % 180 === 0 ? 1 : turn % 90 === 0 ? 0.78 : 0.68})` : "";
  const transform = [directRotate, imgStyle?.transform].filter(Boolean).join(" ") || undefined;

  // With a small copy first, the box is the whole frame from start to end, so
  // nothing moves at the change. The small copy fills it, as the big one will.
  // For a caller that wants the natural size ("auto") scale-down is the same
  // look: a photo that is smaller than the frame is not blown up.
  const box: React.CSSProperties | null = small ? { width: "100%", height: "100%" } : null;
  if (box && imgStyle?.width === "auto" && (shown === src || state.tiny)) box.objectFit = "scale-down";

  return (
    <img
      ref={element}
      // The same element from the small copy to the big photo: a new address in
      // an <img> keeps the old picture on the screen, a new <img> starts empty.
      // Another product is a new <img>, or its photo would stand beside the new name until the next one is here.
      key={`${link} ${rot} ${small || staticSrc ? "static" : `${retryKey} ${attempt}`}`}
      src={shown}
      alt={name}
      loading={priority || big ? "eager" : "lazy"}
      fetchPriority={priority || big ? "high" : undefined}
      // sync: the picture is drawn together with the text beside it, and the
      // change from small to big has no empty frame in between.
      decoding={small ? "sync" : "async"}
      onLoad={onStatus || small ? onLoad : undefined}
      onError={onError}
      // While a failed attempt waits for the next one, the element is still in
      // the DOM. Without this it renders the broken-image glyph and the alt text
      // at the card's 2.6rem font size, clipped mid-word — for 1.5s per card.
      style={{ width: "100%", height: "100%", objectFit: "contain", fontSize: 0, color: "transparent", ...imgStyle, ...box, transform }}
    />
  );
}
