// Feature flags for the 2026 upgrade waves.
//
// The site is a static export — flags are build-time constants. Turning one
// on is a one-line diff (false → true) + deploy; turning it off is the
// reverse. With every flag false the site must behave EXACTLY as before the
// upgrade — that invariant was checked at every wave's quality gate.
//
// Do not read these from env vars or the DB: a static page can't re-evaluate
// them per-request, and hidden runtime state would make "what is live right
// now?" unanswerable from the code alone.
//
// 2026-07-23: ALL flags turned ON with the owner's explicit approval
// ("תדליק את כל הדגלים"). Rollback per flag: docs/ROLLBACK.md.

const FLAGS = {
  /** Wave 1: new clean login/landing screen (replaces the frame-scrub hero). */
  ff_new_landing: true,
  /** Wave 2: EXIF-orientation fix + WebP in the rivhit-img proxy pipeline. */
  ff_image_pipeline_v2: true,
  /** Wave 3: display/carton quantity model (display_qty, order_step, …). */
  ff_display_quantities: true,
  /** Wave 4: address fields (city/street/…) in the registration form. */
  ff_register_address: true,
  /** Wave 5: minimum-order progress bar + VAT breakdown in cart/checkout. */
  ff_min_order_vat_ui: true,
  /** Wave 6: accessibility widget + statement page.
   *  OFF per the owner's explicit request to remove the floating button.
   *  The statement page (/accessibility) is written to match this state —
   *  if this flag is ever turned back on, re-add the widget bullet there. */
  ff_a11y_widget: false,
  /** Wave 7: new visual theme (tokens.css). */
  ff_new_theme: true,
  /** 3B wave 1: the redesigned product card — a calm neutral frame (colour
   *  reserved for meaning, not a per-index rainbow border), barcode||sku on the
   *  code line (matching the Excel export), and a 2-line name clamp (the longest
   *  live product name is 54 chars). The headline price stays PER UNIT — the
   *  owner's standing decision; no whole-pack total is shown.
   *  DEFAULT OFF: with it off the card renders byte-identical to before, so
   *  merging this changes nothing in production until the owner flips it on
   *  after reviewing the staging screenshots. Rollback = set back to false. */
  ff_card_v2: true,
  /** 3B wave 2: at-a-glance in-cart state on the /catalog card — a corner
   *  "בעגלה · N" badge and a green ring on any product already in the cart, so
   *  the buyer sees what they added without opening the drawer. Pure
   *  presentation over the existing cart state; no change to the cart, the
   *  quantity model, or checkout. DEFAULT OFF; rollback = set back to false. */
  ff_card_incart: true,
  /** 3B wave 3: a price-bucket filter row on /catalog (עד ₪5 · ₪5–10 · … · ₪100+),
   *  buckets taken straight from the live price histogram. Browse mode only — it
   *  filters the existing PostgREST products query with gte/lt on price, adds no
   *  RPC argument and no DB change, and is hidden during a text search exactly
   *  like the category chips. DEFAULT OFF; rollback = set back to false. */
  ff_filters_v2: true,
  /** 3B wave 4: clearer cart lines — a per-line total (unit price × quantity)
   *  and an explicit × remove button (which just calls the existing
   *  remove-at-zero path). Presentation only inside the drawer; the submit /
   *  reconcile / checkout logic is untouched. DEFAULT OFF; rollback = false. */
  ff_cart_v2: true,
  /** 3B wave 5: mobile polish on /catalog — the floating cart button clears the
   *  iPhone home indicator (safe-area inset), the search field gets a real
   *  search keyboard that closes on Enter, and the first load shows skeleton
   *  cards instead of a bare "טוען מוצרים…" line. DEFAULT OFF; rollback = false. */
  ff_mobile_polish: true,
  /** 3B wave 5: micro-motion — a 120ms press/hover on the product card, CSS only
   *  (no framer-motion in the catalogue), and nothing animates on a price.
   *  globals.css already neutralises all motion under prefers-reduced-motion, so
   *  this inherits that automatically. DEFAULT OFF; rollback = false. */
  ff_micro_motion: true,
  /** 3B wave 6: 24 category chips do not fit a 390px phone, so the row collapses
   *  to the 6 largest plus an "עוד (N)" toggle that expands the rest in place.
   *  The selected category stays visible even while collapsed. An in-page expand,
   *  not a modal — no focus trap, no scroll lock, nothing to get stuck behind.
   *  DEFAULT OFF; rollback = set back to false. */
  ff_category_sheet: true,
  /** 3B wave 6: "הזמן שוב" on /account — loads a past order's lines back into
   *  the cart. Prices are RE-RESOLVED at today's prices through resolvePrice()
   *  and never taken from the stored order line, quantities are re-normalised to
   *  whole packs, and products that are no longer active are skipped and named.
   *  It only fills the cart — checkout still re-fetches and revalidates every
   *  line, so a stale price cannot survive to an order. DEFAULT OFF. */
  ff_reorder: true,
  /** Manager screen: on /admin/customers, opening a customer now also lists
   *  THEIR orders and what was in each one — date, status, per-line product,
   *  quantity, unit price and line total — plus a roll-up of the products that
   *  customer buys most. The owner could see "5 הזמנות · ₪18,300" but not what
   *  was in them without opening Supabase.
   *  Read-only, and it adds NO access: the existing RLS policies on orders and
   *  order_items already grant a manager SELECT over every row via is_manager().
   *  No database change. Loaded lazily per customer, so the list stays fast as
   *  order volume grows. DEFAULT ON at the owner's request; rollback = false. */
  ff_admin_customer_orders: true,
  /** A real delete control on each cart line: a 44px, red-tinted trash button
   *  instead of the 32px grey "×" glyph ff_cart_v2 shipped, which was easy to
   *  miss and easy to mis-tap. Because deleting a 120-unit line by accident is
   *  destructive and the old control offered no way back, the removal is now
   *  UNDOABLE — the removed line is held and one tap on "ביטול" restores it
   *  exactly, same product, same quantity, same price.
   *  It calls the SAME remove path the stepper already uses (quantity 0), so
   *  nothing new writes to the cart. DEFAULT ON at the owner's request;
   *  rollback = false, which returns the small "×". */
  ff_cart_delete_v2: true,
  /** Sales agents. The owner can mark a person as an agent and give them a
   *  personal ceiling (default 15%); that agent then gets ONE screen where they
   *  can set a customer's fixed discount, never above their own ceiling.
   *  The ceiling is enforced in the DATABASE (set_customer_discount + the
   *  protect_privileged_profile_cols trigger), so turning this flag off hides
   *  the screens but does not weaken the rule. Every change is written to
   *  discount_changes with who did it. DEFAULT ON at the owner's request. */
  ff_agent_discounts: true,
  /** How many products per row: a "בשורה: אוטו · 2 · 3 · 4" control on every
   *  customer catalogue (/catalog, /view, /prices, /collection), remembered per
   *  browser. Presentation only — it sets grid-template-columns and nothing
   *  else. "אוטו" is the pre-existing layout verbatim and the default, so a
   *  customer who never touches it sees no change; turning the flag off hides
   *  the control and returns everyone to that layout. See lib/gridDensity.tsx.
   *  DEFAULT ON at the owner's request. */
  ff_grid_density: true,
  /** Manager screen /admin/collections, "everything at once": one button adds
   *  every product the browser is currently showing (all 856, or one category,
   *  or a search) to the catalogue being edited, with an undo that removes
   *  exactly the rows it just added; and the pricing screen gets a rule row
   *  (X% off / X% on top / one fixed price) that fills every field from the
   *  regular price for the manager to review and save once. Writes go through
   *  the same manager-only RLS table as the single add and the single price
   *  save; no RPC, no schema change. Off = the two controls disappear and the
   *  screen is exactly the one-at-a-time flow it was. DEFAULT ON at the
   *  owner's request. */
  ff_collection_bulk: true,
  /** Leaner sticky bar on every catalogue. The price-bucket row and the
   *  "בשורה / מיון" row stay at the top of the page but no longer STICK: on a
   *  390px phone the pinned bar (search + categories + prices + tools) left
   *  room for two rows of products; the owner asked to see the products.
   *  Search and category chips still stick. Presentation only — the rows are
   *  the same elements, same state, just rendered under the sticky block.
   *  Off = they are pinned again exactly as before. DEFAULT ON at the
   *  owner's request. */
  ff_lean_sticky: true,
  /** Agents own their customers (/admin/customers). The manager maps each
   *  Rivhit agent number to a site account and can set any customer's agent;
   *  an agent sees only his own customers (with their orders), can pull an
   *  unassigned customer by exact phone / ח.פ, and can discount only his own.
   *  Needs supabase/2026-10-agent-customers.sql — applied on staging and
   *  production 2026-10-21 (RLS-tested on staging). ON from 2026-10-21.
   *  Rollback = false: the screen goes back to sending exactly the queries it
   *  sent before; the database rules stay (they are what protect the data). */
  ff_agent_customers: true,
  /** Public product pages for Google: /p/ (every product, by category) and
   *  /p/<id>/ (one page per product — name, photo, category; never a price,
   *  sku or stock count, exactly what the public /view already shows), built
   *  as static HTML at deploy from the same anon catalog_public() RPC, plus
   *  their sitemap entries and a "כל המוצרים" footer link. Nothing existing
   *  changes. Off = no product pages are generated, the sitemap and footer
   *  return to before. See lib/publicProducts.ts. DEFAULT ON at the owner's
   *  request (2026-10-21). */
  ff_public_product_pages: true,
  /** "לקוח קיים" on the customer entry screen: someone who is already a
   *  customer in Rivhit types his ח״פ or phone and his name; if his card is
   *  found he only picks a password and is in, his account opened already
   *  linked to his card (his prices, his discount, his agent). Not found →
   *  "לא קיים ברווחית" and the normal registration. The login form also takes
   *  a phone instead of an email. Server side: supabase/functions/
   *  rivhit-express (captcha fails closed, one site account per card, 30 an
   *  hour at most); every such account is listed on the dashboard (ניהול ←
   *  לקוחות). Off = the tab, the phone login and the notes disappear; accounts
   *  already opened stay as they are. ON from 2026-10-25, after an
   *  independent security review (its findings fixed) and staging tests;
   *  rivhit-express is live in production. DEFAULT ON at the owner's request. */
  ff_rivhit_express: true,
  /** 2026-11 premium redesign: purple-led pastel skin (tokens.css
   *  html.kt-premium), new home page, header, catalogue cards and shell.
   *  Customer / public screens only — /admin keeps the previous look
   *  (app/admin/layout.tsx scopes its colours). Setting this to false only
   *  switches the colour tokens back to the warm ff_new_theme palette — the
   *  new layouts and components stay. A full rollback of the redesign is a
   *  git revert of its merge commit (docs/redesign/04-deploy-rollback.md). */
  ff_premium_theme: true,
  /** Stock count (ספירת מלאי), managers only: /admin/inventory/ and its row in
   *  ניהול ← קטלוג. Scan (camera / keyboard-wedge scanner / search) → type the
   *  counted units → save; a review of the differences against Rivhit and ONE
   *  approve, after which only the counted items are corrected in Rivhit by
   *  stock entry / stock-out documents (uncounted items are never touched).
   *  Depends on supabase/2026-11-inventory-count.sql (inventory_* tables,
   *  product_edit_requests and the inv_* RPCs) and the inventory-sync edge
   *  function. Without them the page shows load errors but writes nothing;
   *  real Rivhit writes additionally need inventory_settings.rivhit_writes_enabled
   *  and rivhit_customer_id (and INVENTORY_RIVHIT_MODE not 'simulation').
   *  Rollback = set to false: the admin row and the page both disappear (the
   *  route redirects to /admin); data already in the tables stays. */
  ff_inventory_count: true,
  /** Price quotes for workers (הצעות מחיר): /admin/quotes/ and its entries in
   *  the menu and in ניהול. Search Rivhit's quotes, pick them (tap or scan),
   *  correct quantities and send the correction for a manager's approval.
   *  Depends on supabase/2026-12-quotes.sql and the `quotes` edge function
   *  (docs/quotes/CONTRACT.md); without them the page says it is not active
   *  yet. Sending to Rivhit is a separate switch in the database
   *  (quote_settings.writes_enabled, off until the owner turns it on).
   *  Rollback = false: the entries disappear and the route redirects away. */
  ff_quotes: true,

  // ---- Rocket, December 2026: docs/performance/ROCKET.md, section 11 ----
  // Each one is speed only. Off = the path from before it, which is still here.
  /** The screen opens from the last known profile and rights of the signed-in
   *  user, and the server's answer corrects it. Off = lib/authLegacy.tsx: every
   *  page waits for the profile first. */
  ff_cached_identity: true,
  /** One request (app_bootstrap / catalog_public_snapshot) instead of seven.
   *  Off = the new functions are never called. When they are missing in the
   *  database the site finds out by itself, but on a first visit a signed-in
   *  user waits for that answer too, about a second. So: first
   *  supabase/2026-12-rocket.sql, then the site. Or publish with this off. */
  ff_one_call: true,
  /** The whole catalogue lives in the browser, so browsing and searching ask
   *  nobody. Off = the three pages from before. */
  ff_local_catalog: true,
  /** A product opens inside the catalogue page. Off = a page of its own. */
  ff_product_in_page: true,
  /** The first products are already in the HTML of /, /view and /prices, and
   *  the list in /public-catalog.json. Never a price. Off = exported empty. */
  ff_products_in_html: true,
  /** Static WebP copies, also for the big product photo. Off = only the small
   *  JPEG copies; big photos through the proxy. */
  ff_fast_photos: true,
  /** Pages and files kept by a service worker for the next visit. Off = the
   *  build publishes a worker that removes itself (docs/ROLLBACK.md). */
  ff_service_worker: true,
  /** supabase-js without its two unused parts. Read by next.config.ts. */
  ff_slim_client: true,
  /** Staff screens: the last list at once, requests side by side. */
  ff_staff_fast: true,
} as const;

export type FeatureFlag = keyof typeof FLAGS;

/** Some flags are built on another one. With that one off they count as off,
 *  so turning a single line off never leaves half a mechanism running. */
const NEEDS: readonly (readonly [FeatureFlag, FeatureFlag])[] = [
  ["ff_local_catalog", "ff_cached_identity"],
  ["ff_product_in_page", "ff_local_catalog"],
  ["ff_products_in_html", "ff_local_catalog"],
  // The same reading in the build: with the product pages off a deploy needs no database (docs/ROLLBACK.md).
  ["ff_products_in_html", "ff_public_product_pages"],
  ["ff_staff_fast", "ff_cached_identity"],
];

export const featureFlags: Readonly<Record<FeatureFlag, boolean>> = (() => {
  const on: Record<FeatureFlag, boolean> = { ...FLAGS };
  for (const [flag, need] of NEEDS) if (!on[need]) on[flag] = false;
  return on;
})();
