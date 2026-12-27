// Static copies of product photos, served by GitHub Pages instead of being
// resized again for every visitor.
//
// WHY: a photo from the rivhit-img edge function is made from the ~3 MB Rivhit
// original on EVERY request. Measured on production: the small one takes 1.6 s
// (median) and dies in 27% of the requests (November), the big one 1-1.6 s and
// 3-7 s in the slow 5% (December). A static file takes one short trip.
//
// WHAT: at deploy time scripts/mirror-images.mjs asks the proxy ONCE for each
// public product and ships its picture as WebP (same EXIF fix, same saved
// rotation: it starts from the proxy's own pixels):
//   /pimg/480/<key>.webp   cards, grids, lists, the cart
//   /pimg/960/<key>.webp   the big photo of a product
//   /pimg/480/<key>.jpg    the proxy's own file, when no WebP could be made
// What really exists in the build is written to imageMirror.data.ts, so the
// browser never asks for a file that is not there.
//
// The small copy of a product that left the public list stays for a year. Managers
// go on meeting it (finished products, old orders, quotes): imageMirror.off.data.ts.
//
// FALLBACK: a photo that is not in the list (a product added since the last
// deploy, a changed rotation), or a static file that fails to load, goes
// through the chain of lib/imageFallback.ts. So a copy can only make a photo
// faster, never lose it.
//
// A copy can be older than the photo: a picture replaced in Rivhit under the
// same id gets a new copy within about three weeks (the script's header).
//
// No React here. Unit-tested in tests/imageMirror.test.mjs, which also checks
// that scripts/mirror-images.mjs derives the same keys and the same addresses.

import { MIRRORED_480 } from "./imageMirror.data";
import { isSitePhoto, normRot } from "./images";

/** Every card, grid and list photo; also what is shown under a big one while it loads. */
export const MIRROR_WIDTH = 480;
/** The big photo of one product. */
export const MIRROR_BIG = 960;

const RIVHIT_PREFIX = "https://api.rivhit.co.il/online/FileService.svc/getItemPic/";

/** Stable, file-name-safe key for (photo, rotation), or "" when the link is
 *  neither a plain Rivhit getItemPic URL nor a photo the manager uploaded. The
 *  key is built from the link's own path segments (no hashing), so two
 *  different photos can never share a file. */
export function mirrorKey(pictureLink: string | null | undefined, rot: number | null | undefined = 0): string {
  const link = (pictureLink || "").trim();
  if (!link.startsWith(RIVHIT_PREFIX)) {
    // An uploaded photo is upright and served as is, so its rotation does not count (lib/images.ts).
    const m = isSitePhoto(link) ? /([^/]+)\/([^/]+)\.jpg$/.exec(link) : null;
    return m ? `site_${m[1]}_${m[2]}` : "";
  }
  const m = /^([0-9]{1,20})\/([A-Za-z0-9]{1,64})$/.exec(link.slice(RIVHIT_PREFIX.length));
  if (!m) return "";
  const r = normRot(rot);
  return `${m[1]}_${m[2]}${r ? `_r${r}` : ""}`;
}

/** Key -> what this build has of the photo: "" both sizes, "-" only the small one, "*" only the small one, as JPEG. */
let copies: Map<string, string> | null = null;
const read = (list: string) => (list ? list.split(",") : []).map((entry): [string, string] => {
  const name = entry.replace(/[-*]$/, "");
  return [name, entry.slice(name.length)];
});
function copyOf(key: string): string | undefined {
  copies ??= new Map(read(MIRRORED_480));
  return copies.get(key);
}
/** More copies: those of products outside the public list, which only managers meet
 *  (app/admin/components/OffCopies.tsx). They never replace an entry of the main list. */
export function addCopies(list: string): void {
  copies ??= new Map(read(MIRRORED_480));
  for (const [name, mark] of read(list)) if (!copies.has(name)) copies.set(name, mark);
}

/** URL of the static copy for a picture `w` pixels wide, or "" when this build has none. */
export function mirrorSrc(
  pictureLink: string | null | undefined,
  w: number,
  rot: number | null | undefined = 0,
  basePath: string = process.env.NEXT_PUBLIC_BASE_PATH || "",
): string {
  if (w <= 0 || w > MIRROR_BIG) return ""; // 0 = the untouched original
  const key = mirrorKey(pictureLink, rot);
  const mark = key ? copyOf(key) : undefined;
  if (mark === undefined) return "";
  if (w <= MIRROR_WIDTH) return `${basePath}/pimg/${MIRROR_WIDTH}/${key}.${mark === "*" ? "jpg" : "webp"}`;
  return mark ? "" : `${basePath}/pimg/${MIRROR_BIG}/${key}.webp`;
}

/** The last few, kept so that the browser keeps the pictures in memory. */
const warmed: HTMLImageElement[] = [];

/** The finger is on a card: fetch the big photo now, so it is there when the
 *  product opens. Only a static copy, never the proxy: that would start a
 *  3 MB resize for every touch. With the ordinary low priority: a finger that
 *  only scrolls must not hold up the photos of the cards. */
export function warmBigPhoto(pictureLink: string | null | undefined, rot: number | null | undefined): void {
  if (typeof Image === "undefined") return;
  const src = mirrorSrc(pictureLink, MIRROR_BIG, rot);
  if (!src || warmed.some((img) => img.getAttribute("src") === src)) return;
  const img = new Image();
  img.src = src;
  warmed.push(img);
  if (warmed.length > 4) warmed.shift();
}
