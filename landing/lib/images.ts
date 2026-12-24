// Build the Rivhit product image URL through our caching proxy edge function.
import { SUPABASE_URL } from "./supabaseUrl";

/** products.rotation_override as whole degrees from 0 to 359. */
export function normRot(rot: number | null | undefined): number {
  const deg = Number(rot);
  return Number.isFinite(deg) ? ((Math.round(deg) % 360) + 360) % 360 : 0;
}

// w: resize width applied on the edge (Rivhit originals are ~3MB; at 480px a
// card image is ~30-60KB). All call sites share w=480 so the CDN caches ONE
// variant per product. Pass w=0 for the untouched original.
//
// v is a cache-buster for the resized pipeline: v2 = EXIF-orientation fix
// (about half the Rivhit photos carry Orientation=6; the first resize
// pipeline stripped the tag without rotating, serving them sideways — the
// old cached variants must be skipped, not waited out for 30 days).
//
// rot: products.rotation_override — set by the manager in the image-fixing
// screens, or automatically to 180 by detect-orientation for phone photos.
// NOTE: the proxy turns photos COUNTER-clockwise (imagescript quirk), both
// for the EXIF tag and for rot, so every upright phone photo needs rot=180
// to show right. See supabase/functions/detect-orientation/lib.ts before
// changing anything about rotation here or in rivhit-img. It joins the cache key so a corrected image replaces
// the crooked cached one immediately.
//
// ANY angle 0-359 is allowed: the proxy also straightens slightly-tilted
// photos, not just quarter turns. Previously anything other than 90/180/270
// was silently dropped here, so a free-angle rotation looked like it did
// nothing. 90/180/270 still produce the exact same URL as before, so every
// already-cached variant stays valid.
export function rivhitImg(pictureLink: string, w = 480, rot = 0): string {
  if (!pictureLink) return "";
  // A photo the manager uploaded (Supabase Storage, already resized and
  // upright at upload time) is served as is — never through the Rivhit proxy,
  // whose allowlist accepts Rivhit only.
  if (isSitePhoto(pictureLink)) return pictureLink.trim();
  const size = w > 0 ? `&w=${w}&v=2` : "";
  const norm = normRot(rot);
  const r = norm ? `&rot=${norm}` : "";
  return `${SUPABASE_URL}/functions/v1/rivhit-img?u=${encodeURIComponent(pictureLink)}${size}${r}`;
}

/** Public path of the manager-uploaded product photos (Supabase Storage,
 *  bucket product-photos; supabase/2026-11-product-photos.sql). */
export const SITE_PHOTO_PATH = "/storage/v1/object/public/product-photos/";
const SITE_PHOTO_RE = /^\/storage\/v1\/object\/public\/product-photos\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9]{10,16}\.jpg$/;

/** True ONLY for a photo uploaded to this project's product-photos bucket:
 *  https, this project's exact host, no credentials/port, the exact
 *  "<product uuid>/<timestamp>.jpg" shape. Anything else is not trusted. */
export function isSitePhoto(link: string | null | undefined): boolean {
  let u: URL;
  let own: URL;
  try {
    u = new URL((link || "").trim());
    own = new URL(SUPABASE_URL);
  } catch {
    return false;
  }
  return (
    u.protocol === "https:" &&
    u.hostname.toLowerCase() === own.hostname.toLowerCase() &&
    !u.username && !u.password && (u.port === "" || u.port === "443") &&
    !u.search && !u.hash &&
    SITE_PHOTO_RE.test(u.pathname)
  );
}
