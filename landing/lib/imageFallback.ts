// Pure fallback state-machine for product images — the ONE place that decides
// which URL a product image tries next and when it gives up.
//
// The chain (each attempt is a single, bounded step — never a loop):
//   0  proxy          rivhit-img resized variant (cached on the CDN)
//   1  proxy-retry    same URL again after a short delay (a cold worker may
//                     simply be warm by now)
//   2  direct         the original Rivhit URL, only when it is real HTTPS —
//                     a TEMPORARY safety net, not the architecture: it ships
//                     the full-size original, so it is used only when no
//                     resized variant could be produced at all
//   3  exhausted      accessible placeholder
//
// Kept free of React so it can be unit-tested with plain node (tests/
// imageFallback.test.mjs) exactly like lib/quantity.ts.

import { isSitePhoto, normRot, rivhitImg } from "./images";

export const ATTEMPT_PROXY = 0;
export const ATTEMPT_PROXY_RETRY = 1;
export const ATTEMPT_DIRECT = 2;
export const ATTEMPT_EXHAUSTED = 3;

export type FallbackStage = "proxy" | "proxy-retry" | "direct" | "exhausted" | "no-url";

/** The exact Rivhit image host+path every legitimate product photo uses
 *  (verified read-only: all 980 active products, and the deployed image-audit
 *  function filters on the same prefix). The direct fallback and the proxy
 *  server-side allowlist (supabase/functions/rivhit-img/lib.ts) are kept in
 *  lockstep — one trusted origin, nothing else. */
const RIVHIT_HOST = "api.rivhit.co.il";
const RIVHIT_PATH_PREFIX = "/online/FileService.svc/getItemPic/";

/** Direct fallback is allowed ONLY for a real HTTPS URL on the exact trusted
 *  Rivhit host+path — never http:, data:, javascript:, an arbitrary HTTPS
 *  tracking host, credentials, an odd port, or free-text junk in the DB.
 *  Parsing with the URL API (not a regex) means userinfo/port tricks like
 *  `https://api.rivhit.co.il@evil.com/…` cannot slip through. */
export function isDirectFallbackAllowed(pictureLink: string): boolean {
  let u: URL;
  try {
    u = new URL((pictureLink || "").trim());
  } catch {
    return false;
  }
  const path = u.pathname.toLowerCase();
  return (
    u.protocol === "https:" &&
    u.hostname.toLowerCase() === RIVHIT_HOST &&
    !u.username &&
    !u.password &&
    (u.port === "" || u.port === "443") &&
    // Case-insensitive prefix (the Rivhit/IIS backend is case-insensitive) and
    // no encoded dot-segments that could escape the getItemPic subtree.
    path.startsWith(RIVHIT_PATH_PREFIX.toLowerCase()) &&
    !path.includes("%2e") &&
    !path.includes("..")
  );
}

/** Human-readable stage (manager diagnostics only — customers never see it). */
export function stageOf(attempt: number, pictureLink: string): FallbackStage {
  // A manager-uploaded photo: tried twice (same URL), never "direct".
  if (isSitePhoto(pictureLink)) {
    if (attempt <= ATTEMPT_PROXY) return "proxy";
    if (attempt === ATTEMPT_PROXY_RETRY) return "proxy-retry";
    return "exhausted";
  }
  // Empty AND syntactically-invalid links are never attempted at all.
  if (!isDirectFallbackAllowed(pictureLink)) return "no-url";
  if (attempt <= ATTEMPT_PROXY) return "proxy";
  if (attempt === ATTEMPT_PROXY_RETRY) return "proxy-retry";
  if (attempt === ATTEMPT_DIRECT) return "direct";
  return "exhausted";
}

/** The URL to load for a given attempt; "" means "render the placeholder".
 *  A source that is not real HTTPS (http:, data:, javascript:, junk) is
 *  rejected up front — it never reaches the proxy, so an invalid link costs
 *  zero network attempts. */
export function srcForAttempt(pictureLink: string, attempt: number, w = 480, rot = 0): string {
  if (isSitePhoto(pictureLink)) return attempt <= ATTEMPT_PROXY_RETRY ? pictureLink.trim() : "";
  if (!isDirectFallbackAllowed(pictureLink)) return "";
  if (attempt <= ATTEMPT_PROXY_RETRY) return rivhitImg(pictureLink, w, rot);
  if (attempt === ATTEMPT_DIRECT) return pictureLink;
  return "";
}

/** Clockwise degrees (CSS) that give the untouched original the look the proxy
 *  gives it. The proxy bakes the saved rotation into the pixels, COUNTER-
 *  clockwise, and it applies a phone's EXIF tag the wrong way round: every
 *  upright phone photo therefore carries a saved 180
 *  (supabase/functions/detect-orientation/lib.ts). The browser applies the tag
 *  the right way, so around 180 only the rest is left to turn. (A photo without
 *  a tag that really needs 180 cannot be told apart here; those are rare.) */
export function directTurn(rot: number): number {
  const saved = normRot(rot);
  return normRot(saved > 90 && saved < 270 ? 180 - saved : -saved);
}

/** Next step after `attempt` failed, or null when the chain is done.
 *  The delay before the proxy retry gives a cold edge worker time to warm up;
 *  a source that can never work (non-HTTPS) skips the direct stage entirely. */
export function nextAttempt(
  attempt: number,
  pictureLink: string
): { attempt: number; delayMs: number } | null {
  if (attempt >= ATTEMPT_EXHAUSTED) return null;
  if (attempt === ATTEMPT_PROXY) return { attempt: ATTEMPT_PROXY_RETRY, delayMs: 1200 };
  if (attempt === ATTEMPT_PROXY_RETRY) {
    return isDirectFallbackAllowed(pictureLink)
      ? { attempt: ATTEMPT_DIRECT, delayMs: 300 }
      : { attempt: ATTEMPT_EXHAUSTED, delayMs: 0 };
  }
  return { attempt: ATTEMPT_EXHAUSTED, delayMs: 0 };
}

/** The complete onError decision, as pure data — ProductImage only executes
 *  it. `schedule` = arm ONE timer for the next attempt; `fail` = terminal,
 *  render the placeholder and report `attempt` as the stage that died. */
export type ErrorDecision =
  | { type: "schedule"; attempt: number; delayMs: number }
  | { type: "fail"; attempt: number };

export function reduceError(attempt: number, pictureLink: string, w = 480, rot = 0): ErrorDecision {
  const next = nextAttempt(attempt, pictureLink);
  if (!next) return { type: "fail", attempt };
  // A next stage with nothing to load (e.g. non-HTTPS source before the
  // direct hop) terminates immediately — recorded as the terminal attempt so
  // stageOf reports "exhausted", never a live stage.
  if (!srcForAttempt(pictureLink, next.attempt, w, rot)) {
    return { type: "fail", attempt: next.attempt };
  }
  return { type: "schedule", attempt: next.attempt, delayMs: next.delayMs };
}
