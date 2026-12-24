"use client";

// The public, read-only catalogue (no login, no ordering) behind both links:
//   /view   → WITHOUT prices
//   /prices → WITH prices
// It shows only name / picture / category (+price on the prices one) — never
// sku/barcode or stock.
//
// The first products and all categories are in the HTML of the page (`first`), so
// there is something to see before any code runs, and the rest comes from this
// phone or from the CDN (lib/catalogStore.ts). Every category and search is then
// answered right here. No price is ever in the HTML.

import { memo, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import Link from "next/link";
import SiteHeader from "./SiteHeader";
import SiteFooter from "./SiteFooter";
import LoadMoreTail from "./LoadMoreTail";
import PaperNote from "./PaperNote";
import ProductImage from "./ProductImage";
import ProductPreview from "./ProductPreview";
import { cameBack, PAGE, useChosenInSight, useFromTheStart, useLinkToHere, usePages, useUrlCategory } from "./usePages";
import { usePreview } from "./usePreview";
import { useAuth } from "../../lib/auth";
import { runQuery } from "../../lib/catalogQuery";
import { refreshCatalog, useCatalog, type CatalogRow, type FirstScreen } from "../../lib/catalogStore";
import { BUSINESS_NAME, BUSINESS_TAGLINE } from "../../lib/config";
import { featureFlags } from "../../lib/featureFlags";
import { gridColumns, GridDensityPicker, useGridDensity, type GridDensity } from "../../lib/gridDensity";
import { sanitizeQuery } from "../../lib/searchRank";
import { useShopSettings } from "../../lib/siteSettings";
import { countLabel, ils, num, tokens } from "../../lib/ui";
import { readUrlCategory, writeUrlCategory } from "../../lib/urlCategory";
import ui from "./PublicCatalog.module.css";

// The "בשורה" picker scrolls away with the page instead of pinning (see ff_lean_sticky).
const ffLeanSticky = featureFlags.ff_lean_sticky;
// The first cards' photos load immediately and first (ProductImage priority):
// they are on the opening screen — or the first row just under the search and
// categories on a phone. All later photos load lazily as they come near.
const PRIORITY_IMAGES = 6;
/** From here on the browser may skip a card that is far from the screen. */
const FAR = 12;

// Inactive category chips cycle through the premium pastels (ink text on
// every one ≥13.5:1); the active chip is solid purple with white text.
const CHIP_PASTELS = [
  "var(--kp-lav, #EEE5FF)",
  "var(--kp-mint, #D8F5EB)",
  "var(--kp-sky, #DBEEFF)",
  "var(--kp-peach, #FFE8D6)",
  "var(--kp-pink, #FFE3F1)",
];

type Preview = (p: CatalogRow, opener: HTMLElement) => void;

/** What he was looking for on each of the two pages, for the way back to it (the phone's back button). */
const typed = { prices: "", public: "" };

export default function PublicCatalog({ showPrices, first }: { showPrices: boolean; first: FirstScreen }) {
  const scope = showPrices ? "prices" : "public";
  const c = useCatalog(scope, first);
  const { vatIncluded } = useShopSettings();
  // Only to pick which call to action the banner shows — no data depends on it.
  const { session } = useAuth();

  const [input, setInput] = useState(() => (cameBack() ? typed[scope] : ""));
  useEffect(() => { typed[scope] = input; }, [scope, input]);
  const [category, setCategory] = useState(() => (cameBack() ? readUrlCategory() ?? "all" : "all"));
  useUrlCategory(setCategory);
  const choose = (name: string) => { setCategory(name); writeUrlCategory(name); };
  useLinkToHere(() => { setInput(""); choose("all"); });
  // Products per row — the visitor's own choice, remembered per browser.
  const [density, setDensity] = useGridDensity();

  // The letter is drawn at once; the grid follows when there is time for it.
  const text = useDeferredValue(input);
  const asked = sanitizeQuery(text);
  // An unknown or stale name in a link: "הכל". Until the products are here the
  // list of categories may still be the one of the last deploy.
  const activeCat = c.status !== "ready" || c.categories.some((x) => x.category === category) ? category : "all";
  // The HTML has only the opening view. Any other question waits for all products.
  const opening = c.status === "first" && activeCat === "all" && !asked;
  const ready = c.status === "ready" || opening;
  const found = useMemo(() => runQuery({ rows: c.rows }, { text, category: activeCat, sort: "name" }, "public"), [c.rows, text, activeCat]);
  const total = opening ? c.total : found.rows.length;
  const question = ready ? `${activeCat}|${asked}` : "";

  // What he typed before the code was here: the field shows it, and nobody has looked for it yet.
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => { if (field.current?.value) setInput(field.current.value); }, []);

  const bar = useRef<HTMLDivElement>(null);
  const results = useRef<HTMLDivElement>(null);
  useFromTheStart(question, bar, results);
  const chips = useChosenInSight(activeCat, c.categories.length);
  const inCategory = activeCat === "all" ? "" : ` בקטגוריה ״${activeCat}״`;
  // Of a search it is what was found: "0 מוצרים בקטגוריה ״סליים״" would say that the category is empty.
  const howMany = (!asked ? countLabel(total) : total === 0 ? "לא נמצאו מוצרים" : total === 1 ? "נמצא מוצר אחד" : `נמצאו ${countLabel(total)}`) + inCategory;

  const [preview, openPreview, closePreview] = usePreview<CatalogRow>();

  // The names are here (from the build), and the prices did not come.
  const noPrices = showPrices && c.offline && c.rows.some((r) => r.price === null);
  const [asking, setAsking] = useState(false);
  const tryAgain = () => { setAsking(true); void refreshCatalog(scope, true).finally(() => setAsking(false)); };

  return (
    <>
      <SiteHeader />
      <main id="main-content" tabIndex={-1} className={ui.main}>
        <section className={ui.banner} aria-labelledby="kt-public-title">
          <div className={ui.bannerText}>
            <p className={ui.eyebrow}>{BUSINESS_NAME} · {BUSINESS_TAGLINE}</p>
            <h1 id="kt-public-title" className={ui.title}>
              {showPrices ? "קטלוג ומחירון" : "קטלוג המוצרים"}
            </h1>
            <p className={ui.meta}>
              {ready ? `${howMany} · ` : ""}לצפייה בלבד
              {showPrices && vatIncluded ? " · המחירים כוללים מע״מ" : ""}
            </p>
          </div>
          {/* Guest call to action — the same two ways in the header and the
              /p/<id> pages already offer (open an account / log in). A
              signed-in customer gets the way to their ordering catalogue
              instead (the same link the header shows them). */}
          <div className={ui.cta}>
            {session ? (
              <>
                <p className={ui.ctaTitle}>אתם מחוברים — ההזמנה נעשית מקטלוג הלקוחות</p>
                <div className={ui.ctaRow}>
                  <Link href="/catalog" className={ui.ctaPrimary}>לקטלוג הלקוחות</Link>
                </div>
              </>
            ) : (
              <>
                <p className={ui.ctaTitle}>
                  {showPrices ? "להזמנה אונליין — ללקוחות עסקיים רשומים" : "המחירים מוצגים ללקוחות עסקיים רשומים"}
                </p>
                <div className={ui.ctaRow}>
                  <Link href="/register" className={ui.ctaPrimary}>פתיחת חשבון סיטונאי</Link>
                  <Link href="/login" className={ui.ctaGhost}>התחברות ללקוחות</Link>
                </div>
              </>
            )}
          </div>
        </section>

        <div ref={bar} className={ui.toolbar}>
          <div className={ui.searchWrap}>
            <svg className={ui.searchIcon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true" focusable="false">
              <circle cx="11" cy="11" r="7" />
              <path d="M20 20l-3.6-3.6" />
            </svg>
            <input
              ref={field}
              type="search"
              id="kt-public-search"
              name="public-search"
              // A real programmatic name — placeholder alone is not a label
              // (it vanishes on input and many screen readers skip it).
              aria-label="חיפוש מוצר לפי שם"
              placeholder="חיפוש מוצר…"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              // The results follow every letter, so the search key only closes the keyboard.
              enterKeyHint="search"
              onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
              className={ui.search}
            />
          </div>
          {c.categories.length > 0 && (
            <div ref={chips} role="group" aria-label="סינון לפי קטגוריה" className={ui.chips}>
              {[{ category: "all", n: 0 }, ...c.categories].map((x, i) => (
                <button
                  key={x.category}
                  type="button"
                  onClick={() => choose(x.category)}
                  aria-pressed={activeCat === x.category}
                  className={ui.chip}
                  style={{ "--chip-bg": CHIP_PASTELS[i % CHIP_PASTELS.length] } as CSSProperties}
                >
                  {x.category === "all" ? "הכל" : `${x.category} (${x.n})`}
                </button>
              ))}
            </div>
          )}
          {!ffLeanSticky && (
            <div className={ui.densityRow}>
              <GridDensityPicker value={density} onChange={setDensity} />
            </div>
          )}
        </div>
        {ffLeanSticky && (
          <div className={ui.densityRowLean}>
            <GridDensityPicker value={density} onChange={setDensity} />
          </div>
        )}

        <div ref={results}>
          {/* Between the title of the page (h1) and the names of the products (h3). */}
          <h2 className={ui.srOnly}>המוצרים</h2>
          <p role="status" className={ui.srOnly}>{ready ? howMany : ""}</p>
          {noPrices ? (
            <div className={ui.note}>
              <p role="status" className={ui.noteText}>המחירים לא הגיעו. בדקו את החיבור ונסו שוב.</p>
              <button type="button" onClick={tryAgain} disabled={asking} className={ui.ghostBtn}>{asking ? "רגע…" : "נסו שוב"}</button>
            </div>
          ) : c.offline && <p role="status" className={ui.offline}>אין חיבור כרגע. ייתכן שהקטלוג לא מעודכן לגמרי.</p>}
          {ready ? (
            total === 0 ? (
              <div className={ui.state}>
                <div className={ui.stateIcon} aria-hidden="true">🔎</div>
                <p className={ui.stateText}>
                  לא נמצאו מוצרים{text ? ` עבור ״${text}״` : ""}{inCategory}. נסו לכתוב חלק מהשם — החיפוש יודע להשלים לבד.
                </p>
                {inCategory && <button type="button" onClick={() => choose("all")} className={`${ui.ghostBtn} ${ui.stateBtn}`}>חיפוש בכל הקטלוג</button>}
              </div>
            ) : (
              <>
                {found.fuzzy && (
                  <div className={ui.note}>
                    <p className={ui.noteText}>🔎 לא מצאנו התאמה מדויקת ל־״{text}״{inCategory} — אלה המוצרים הכי דומים:</p>
                    {inCategory && <button type="button" onClick={() => choose("all")} className={ui.ghostBtn}>חיפוש בכל הקטלוג</button>}
                  </div>
                )}
                <Grid rows={found.rows} total={total} question={question} density={density} showPrices={showPrices} onPreview={openPreview} />
              </>
            )
          ) : c.status === "error" ? (
            <div className={ui.state}>
              <div className={ui.stateIcon} aria-hidden="true">🧸</div>
              <p className={ui.errorText}>טעינת הקטלוג נכשלה. בדקו את החיבור ונסו שוב.</p>
              <button type="button" onClick={() => void refreshCatalog(scope, true)} className={ui.ghostBtn}>נסו שוב</button>
            </div>
          ) : (
            <div className={ui.state} role="status">
              <p className={ui.loadingText}><span className="kt-spinner" aria-hidden="true" /> טוען מוצרים…</p>
            </div>
          )}
        </div>
      </main>
      <SiteFooter />

      {preview && (
        <ProductPreview product={preview} onClose={closePreview}>
          {showPrices && preview.price !== null && (
            <p className={ui.dialogPrice}>
              {ils(preview.price)}
              {vatIncluded && (
                <span style={{ fontFamily: tokens.assistant, fontWeight: 400, fontSize: "0.85rem", color: tokens.dim }}>
                  {" "}· כולל מע״מ
                </span>
              )}
            </p>
          )}
        </ProductPreview>
      )}
    </>
  );
}

/** `total` is more than the rows only at the very start, when the page has just
 *  the products of its HTML. */
const Grid = memo(function Grid({ rows, total, question, density, showPrices, onPreview }: {
  rows: readonly CatalogRow[]; total: number; question: string; density: GridDensity; showPrices: boolean; onPreview: Preview;
}) {
  const { count, end } = usePages(question, rows.length, density);
  return (
    <>
      <PaperNote shown={Math.min(count, rows.length)} total={total} />
      <div data-density={density} className={ui.grid} style={{ gridTemplateColumns: gridColumns(density) }}>
        {rows.slice(0, count).map((p, i) => <Card key={p.id} p={p} place={i} showPrice={showPrices} onPreview={onPreview} />)}
      </div>
      <div ref={end} aria-hidden="true" />
      {total > rows.length ? (
        <LoadMoreTail shown={rows.length} total={total} columns={gridColumns(density)} />
      ) : count >= total && total > PAGE ? (
        <div className={ui.endNote}>
          <p>
            זהו — רואים את כל {num(total)} המוצרים ✔
          </p>
        </div>
      ) : null}
    </>
  );
});

// The whole card is one real <button>: reachable with Tab, activated with
// Enter/Space, announced with the product name — not a div with an onClick.
const Card = memo(function Card({ p, place, showPrice, onPreview }: { p: CatalogRow; place: number; showPrice: boolean; onPreview: Preview }) {
  return (
    <button
      type="button"
      className={`kt-card ${ui.card}${place >= FAR ? ` ${ui.far}` : ""}`}
      onClick={(e) => onPreview(p, e.currentTarget)}
      aria-haspopup="dialog"
      aria-label={`תצוגה מקדימה: ${p.name}${showPrice && p.price !== null ? `, ${ils(p.price)}` : ""}`}
      // Inline on purpose: tokens.css lifts the card on hover by
      // re-declaring --kt-shadow-card, which this re-resolves.
      style={{ boxShadow: tokens.shadowCard }}
    >
      {/* No stock badge: quantities in Rivhit are not maintained
          reliably (new items arrive as 0), so an automatic
          "אזל מהמלאי" label mislabels products that ARE in stock. */}
      {/* Uniform frame: square in every column width (aspectRatio,
          not a fixed height), object-fit contain so no toy is
          ever cropped or stretched, small inner padding, one
          soft pastel backdrop. */}
      <div className={ui.frame}>
        <ProductImage pictureLink={p.picture_link} name={p.name} rotation={p.rotation_override ?? 0} priority={place < PRIORITY_IMAGES} />
      </div>
      {/* Clamped to three lines. Rivhit names run to 120 characters, and one
          long name stretched its card to 453px against 300px for its
          neighbours — which stretches the whole grid row. title keeps the
          full name one hover away; the product page always shows it. */}
      <h3 className={ui.name} title={p.name}>{p.name}</h3>
      {p.category && (
        <div className={ui.cat}>{p.category}</div>
      )}
      {showPrice && (
        // Not known yet: an empty line of the same height, never ₪0.00.
        <div className={ui.price}>{p.price === null ? "\u00a0" : ils(p.price)}</div>
      )}
    </button>
  );
});
