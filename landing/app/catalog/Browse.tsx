"use client";

// The catalogue of a signed-in customer: search, categories, prices, grid.
//
// All of it is answered on this phone (lib/catalogQuery.ts); the server is asked
// behind, by lib/catalogStore.ts, and what it changes appears by itself. The page
// has its real frame from the first moment, also in the exported HTML, and the
// products take their places in it.

import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import PaperNote from "../components/PaperNote";
import { PAGE, useFromTheStart, useLinkToHere, usePages, useUrlCategory } from "../components/usePages";
import { shownFor, type Query } from "../../lib/catalogQuery";
import { clearCatalogReturn, saveCatalogReturn, type CatalogReturn } from "../../lib/catalogReturn";
import { cartSum, getCart, useCart } from "../../lib/cartStore";
import { refreshCatalog, type Catalog, type CatalogRow } from "../../lib/catalogStore";
import { useAuth } from "../../lib/auth";
import { featureFlags } from "../../lib/featureFlags";
import { gridColumns, GridDensityPicker, useGridDensity, type GridDensity } from "../../lib/gridDensity";
import { currentUid } from "../../lib/identity";
import { useShopCatalog } from "../../lib/orderFor";
import { useAsking } from "../../lib/newOrder";
import { regularPrice } from "../../lib/pricing";
import { SEARCH_ID } from "../../lib/pad";
import { normalizeHe, sanitizeQuery } from "../../lib/searchRank";
import { useShopSettings } from "../../lib/siteSettings";
import { writeUrlCategory } from "../../lib/urlCategory";
import { ils, num } from "../../lib/ui";
import { productInAddress } from "../product/address";
import { priceOf } from "./price";
import { useManagerKit } from "./managerKit";
import ProductCard, { cx, lastRounded, type OpenCard } from "./ProductCard";
import Usual from "./Usual";
import css from "./catalog.module.css";

// 2026-11 premium redesign: pastel tints rotated across category chips.
const CHIP_TINTS = [css.chipLav, css.chipMint, css.chipSky, css.chipPeach, css.chipPink];

// Wave 5: minimum-order line above the grid.
const ffMinVat = featureFlags.ff_min_order_vat_ui;
// 3B wave 3: price-bucket filter (browse mode only). Off = the control never renders.
const ffFilters = featureFlags.ff_filters_v2;
// The price buckets and the "בשורה / מיון" row scroll away with the page
// instead of pinning: the pinned bar was eating the phone's screen.
const ffLeanSticky = featureFlags.ff_lean_sticky;
// Buckets straight from the live price histogram (median ₪13, 84% under ₪50).
// lo is inclusive, hi exclusive, so the ranges partition the catalogue with no
// product counted twice.
const PRICE_BUCKETS: { key: string; label: string; lo?: number; hi?: number }[] = [
  { key: "all", label: "כל המחירים" },
  { key: "u5", label: "פחות מ־₪5", hi: 5 },
  { key: "5-10", label: "₪5–10", lo: 5, hi: 10 },
  { key: "10-20", label: "₪10–20", lo: 10, hi: 20 },
  { key: "20-50", label: "₪20–50", lo: 20, hi: 50 },
  { key: "50-100", label: "₪50–100", lo: 50, hi: 100 },
  { key: "100+", label: "₪100+", lo: 100 },
];
// 3B wave 5: mobile polish (safe-area, search keyboard, skeletons).
const ffMobile = featureFlags.ff_mobile_polish;
// 3B wave 6: collapse the 24-chip category row to the 6 largest + an "עוד" toggle.
const ffCatSheet = featureFlags.ff_category_sheet;
const CAT_CHIPS_COLLAPSED = 6;

const countLabel = (n: number) => (n === 1 ? "מוצר אחד" : `${num(n)} מוצרים`);

/** All that is in the cart. */
const units = () => Object.values(getCart()).reduce((n, l) => n + l.qty, 0);

/** `restored`: the view he left on the way to a product page (lib/catalogReturn.ts).
 *  `onOpen`: a card was tapped, and this view is already remembered. */
const Browse = memo(function Browse({ restored, onOpen }: { restored: CatalogReturn | null; onOpen: OpenCard }) {
  const c = useShopCatalog();
  const { isManager, loading } = useAuth(), kit = useManagerKit(isManager), asking = useAsking();
  /** A manager came to write an order: no banner, and the filters behind one button, on every screen. (Until we know who it is: headGuard.ts.) */
  const lean = isManager ? css.lean : loading ? css.leanLater : "";
  const { vatIncluded } = useShopSettings();
  const [input, setInput] = useState(restored?.input ?? "");
  const [category, setCategory] = useState(restored?.activeCat ?? "all");
  const [sort, setSort] = useState<Query["sort"]>(restored?.sort ?? "name");
  const [bucketKey, setBucketKey] = useState(restored?.priceBucket ?? "all");
  useUrlCategory(setCategory, !!restored);
  /** On a phone the prices, the columns and the order of the list stand behind one button. */
  const [toolsOpen, setToolsOpen] = useState(false);
  /** Also in the address: after a reload he is still in the category he chose. */
  const choose = (name: string) => { setCategory(name); writeUrlCategory(name); };
  useLinkToHere(() => { setInput(""); setBucketKey("all"); choose("all"); });
  // Products per row — the customer's own choice, remembered per browser.
  const [density, setDensity] = useGridDensity();

  // The letter is drawn at once; the grid follows when there is time for it.
  const text = useDeferredValue(input);
  const searching = text.trim().length >= 2;
  /** The words for which he asked to look in all categories. Other words begin in his category again. */
  const [everywhere, setEverywhere] = useState<string | null>(null);
  // An unknown or stale name in a link, or a category that was closed: "הכל",
  // or he could not leave it (there would be no chip that is lit).
  const activeCat = c.categories.some((x) => x.category === category) ? category : "all";
  const bucket = PRICE_BUCKETS.find((b) => b.key === bucketKey) ?? PRICE_BUCKETS[0];
  const ready = c.status === "ready";
  const found = useMemo(
    () => shownFor({ rows: c.rows }, { text, category: activeCat, lo: ffFilters ? bucket.lo : undefined, hi: ffFilters ? bucket.hi : undefined, sort }, everywhere === text,
      (r) => priceOf(r, { priceMap: c.priceMap, discount: c.discount }).pays),
    [c.rows, c.priceMap, c.discount, text, activeCat, bucket, sort, everywhere],
  );
  const total = found.rows.length;
  const question = ready ? [activeCat, bucket.key, sort, sanitizeQuery(text), searching && activeCat !== "all" && !found.only ? "+" : ""].join("|") : "";

  // What he typed before the code was here: the field shows it, and nobody has looked for it yet.
  const field = useRef<HTMLInputElement>(null);
  /** How many units were in the cart when the words were written. */
  const wrote = useRef(0);
  useLayoutEffect(() => { if (field.current?.value) setInput(field.current.value); wrote.current = units(); }, []);

  // A manager who gave a product its quantity looks for the next one: the words that found it are done, and a press on the field
  // (or "הבא" on the number pad) empties it.
  /** With the words the card is gone, and what it said about its quantity: said here once more, until he writes. */
  const [said, setSaid] = useState<{ name: string; units: number } | null>(null);
  const nextProduct = () => { if (isManager && input && units() !== wrote.current) { setInput(""); wrote.current = units(); setSaid(lastRounded()); } };

  const bar = useRef<HTMLDivElement>(null);
  const results = useRef<HTMLDivElement>(null);
  useFromTheStart(question, bar, results);

  // With the tablet's keyboard open only the upper half of the screen is left. So when a manager begins to write, the bar goes to
  // where it sticks: under it stand the line that says where he looks, and a whole row of products.
  useLayoutEffect(() => {
    const b = bar.current;
    if (!searching || !isManager || !b || !window.matchMedia("(pointer: coarse)").matches) return;
    const over = b.getBoundingClientRect().top - (parseFloat(getComputedStyle(b).top) || 0);
    if (over > 0) window.scrollBy({ top: over, behavior: "instant" });
  }, [searching, isManager]);

  // Remembers this view, for a way back that leads over the product PAGE (he
  // loads the product again, or opened it by a link). Never twice.
  useEffect(clearCatalogReturn, []);
  const view = useRef({ activeCat, input: text, sort, priceBucket: bucket.key });
  useEffect(() => { view.current = { activeCat, input: text, sort, priceBucket: bucket.key }; });
  const open = useCallback<OpenCard>((e, id) => {
    const uid = currentUid();
    const cards = results.current?.querySelectorAll("[data-pid]").length ?? 0;
    if (uid) saveCatalogReturn({ uid, ...view.current, pages: Math.max(1, Math.ceil(cards / PAGE)), ...spotOf(id) });
    onOpen(e, id);
  }, [onOpen]);

  // The order is the server's: Rivhit's own group order, which is how the owner
  // and his father see the categories in Rivhit.
  const [catsExpanded, setCatsExpanded] = useState(false);
  const visibleCats = useMemo(() => {
    if (!ffCatSheet || catsExpanded) return c.categories;
    const top = c.categories.slice(0, CAT_CHIPS_COLLAPSED);
    // The active filter is never hidden from the person who set it.
    const active = c.categories.slice(CAT_CHIPS_COLLAPSED).find((x) => x.category === activeCat);
    return active ? [...top, active] : top;
  }, [c.categories, catsExpanded, activeCat]);
  const hiddenCats = c.categories.length - visibleCats.length;
  // The chosen one comes last in the row, out of sight: then nothing on the screen says what he is looking at.
  const chips = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // "הכל" stands first; whoever pressed it has seen it.
    const row = activeCat === "all" || catsExpanded ? null : chips.current, lit = row?.querySelector('[aria-pressed="true"]');
    if (!row || !lit) return;
    const a = lit.getBoundingClientRect(), b = row.getBoundingClientRect();
    row.scrollLeft += a.left + a.width / 2 - (b.left + b.width / 2);
  }, [activeCat, catsExpanded, searching, c.categories]);
  // He writes the name of a category: "מבצעים" is in no product, and in the category there are 145. (A manager is not offered the one he stands in: it took the place of a row.)
  const words = normalizeHe(text);
  const named = searching && words.length >= 3 ? c.categories.filter((x) => !(isManager && x.category === activeCat) && ` ${normalizeHe(x.category)}`.includes(` ${words}`)) : [];

  const toCategory = (x: (typeof named)[number]) => (
    <button key={x.category} type="button" onClick={() => { setInput(""); choose(x.category); }} className={cx(css.chip, css.chipAll)}>
      {isManager && "קטגוריה: "}{x.category} <span className={css.chipCount}>({x.n})</span>
    </button>
  );

  // The price-bucket row and the tools row ("בשורה" + "מיון"). With
  // ff_lean_sticky they render right UNDER the sticky block, so they are there
  // at the top of the page and scroll away with it. A text search runs over all
  // prices and is ranked by relevance, so both controls are hidden then: they
  // must never imply a filter that is not applied.
  const belowBar = !searching && (
    <>
      {ffFilters && (
        <div role="group" aria-label="סינון לפי מחיר" className={css.bucketRow}>
          <span aria-hidden="true" className={css.bucketLabel}>מחיר:</span>
          {PRICE_BUCKETS.map((b) => (
            <button key={b.key} onClick={() => setBucketKey(b.key)} aria-pressed={bucket === b} className={cx(css.bucket, bucket === b && css.bucketActive)}>
              {b.label}
            </button>
          ))}
        </div>
      )}
      <div className={css.toolRow}>
        <GridDensityPicker value={density} onChange={setDensity} />
        <div className={css.sortWrap}>
          <label htmlFor="kt-sort" className={css.sortLabel}>מיון:</label>
          <select id="kt-sort" value={sort} onChange={(e) => setSort(e.target.value as Query["sort"])} className={css.sort}>
            <option value="name">שם (א-ת)</option>
            <option value="price_asc">מחיר: מהזול ליקר</option>
            <option value="price_desc">מחיר: מהיקר לזול</option>
          </select>
        </div>
      </div>
    </>
  );

  // The expand/collapse control. Its POSITION depends on state, which is the
  // whole point: collapsed it stands at the end of the one-line chip strip and
  // does not scroll away with it, where "עוד N" reads as "there is more past the
  // edge". (On a line of its own it took 42 px of every screen, all the time.)
  // Expanded it moves ABOVE the list — the owner opened the categories on a
  // phone and could not get out, because a below-the-list control sits under ~12
  // rows of wrapped chips and off the bottom of the screen. Exactly one copy
  // renders at a time.
  const catToggle = ffCatSheet && !searching && (hiddenCats > 0 || catsExpanded) ? (
    <button onClick={() => setCatsExpanded((v) => !v)} aria-expanded={catsExpanded} aria-label={catsExpanded ? undefined : `עוד ${hiddenCats} קטגוריות`} className={cx(css.catToggle, catsExpanded && css.catToggleOpen)}>
      {catsExpanded ? "✕ סגירת הקטגוריות" : <span>עוד {hiddenCats}<span className={css.wideOnly}> קטגוריות</span> ↓</span>}
    </button>
  ) : null;
  const wrapped = ffCatSheet && catsExpanded;
  const toolsButton = (more?: string) => (
    <button type="button" aria-expanded={toolsOpen} onClick={() => setToolsOpen((x) => !x)} className={cx(css.phoneTools, more)} data-on={bucket.key !== "all" || sort !== "name" ? "" : undefined}>
      {toolsOpen ? "✕ סגירה" : bucket.key !== "all" ? `סינון: ${bucket.label}` : "סינון ומיון"}
    </button>
  );

  return (
    <>
      <section className={cx(css.hero, lean)}>
        <div aria-hidden="true" className={css.heroGlowA} />
        <div aria-hidden="true" className={css.heroGlowB} />
        <span aria-hidden="true" className={css.heroToy}>🧸</span>
        <div className={css.heroInner}>
          <span className={css.heroEyebrow}>✦ כרם טויס · לקוחות עסקיים</span>
          <h1 className={css.heroTitle}>הקטלוג הסיטונאי</h1>
          <p className={css.heroTag}>כל הצעצועים שילדים אוהבים — במחירי סיטונאות</p>
          <ul className={css.heroStats}>
            {/* Until the number is known its place is kept, and nothing is claimed. */}
            {c.status !== "error" && <li className={css.heroStat} style={{ visibility: ready ? undefined : "hidden" }}>{total === 1 ? "מוצר אחד" : <><span className={css.heroStatStrong}>{ready ? num(total) : "000"}</span> מוצרים</>}</li>}
            <li className={css.heroStat}>מעודכן ישירות מהמלאי</li>
            {vatIncluded ? <li className={css.heroStat}>המחירים כוללים מע״מ</li> : null}
          </ul>
        </div>
      </section>
      {isManager ? <div className={css.orderRow}>{kit && <><kit.WhoMark /><kit.OrderPercent top />{!searching && toolsButton(css.wideTools)}</>}</div> : <InfoRow discount={c.discount} />}
      {asking && kit && <kit.WhoFirst />}

      <Usual />
      <div ref={bar} className={css.sticky}>
        <div className={css.searchLine}>
        <div className={css.searchWrap}>
          <svg className={css.searchIcon} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" strokeWidth="2.2" />
            <path d="M15.5 15.5L20.5 20.5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
          </svg>
          <input
            ref={field}
            type="search"
            id={SEARCH_ID}
            name="catalog-search"
            // A real programmatic name — placeholder alone is not a label
            // (it vanishes on input and many screen readers skip it).
            aria-label="חיפוש מוצר לפי שם, קוד פריט או ברקוד"
            placeholder={activeCat === "all" ? "חיפוש לפי שם, קוד פריט או ברקוד…" : `חיפוש ב״${activeCat}״…`}
            value={input}
            onChange={(e) => { setInput(e.target.value); setSaid(null); wrote.current = units(); }}
            onFocus={nextProduct}
            // Wave 5 (ff_mobile_polish): a real search keyboard, and Enter closes
            // it instead of doing nothing — the results already follow every letter.
            enterKeyHint={ffMobile ? "search" : undefined}
            onKeyDown={ffMobile ? (e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } } : undefined}
            className={cx(css.search, css.searchOwn)}
          />
          {input && (
            <button type="button" aria-label="ניקוי החיפוש" onClick={() => { setInput(""); field.current?.focus(); }} className={css.searchClear}>×</button>
          )}
        </div>
        {kit && <kit.SayOrder />}
        </div>
        {/* Category chips apply while browsing. A search stays in the category
            he stands in (D-047), and one line says which. All the chips would
            take the place of the results.
            The chip row stays a single scrolling line while collapsed: wrapping 6
            chips took three rows at 390px. Expanded, the row wraps so all 24 are
            laid out at once — but CAPPED at 38vh and scrolled internally, which
            keeps products visible and the close button on screen. */}
        {said && <p role="status" className={css.said}><b>{said.name}:</b> עיגלנו ל־{num(said.units)} יח׳, מארזים שלמים</p>}
        {catsExpanded && catToggle && <div style={{ marginTop: "0.35rem" }}>{catToggle}</div>}
        {searching && ready && (activeCat !== "all" || (isManager && named.length > 0)) && (
          <div className={css.within}>
            {activeCat !== "all" && <span className={css.withinText}>{found.only ? <>מחפשים רק ב<b>״{activeCat}״</b></> : found.notHere ? <>אין ב<b>״{activeCat}״</b>. מוצג מה שיש בקטגוריות אחרות</> : everywhere === text ? "מוצג מכל הקטגוריות" : <>אין ב<b>״{activeCat}״</b></>}</span>}
            {found.only && <button type="button" onClick={() => setEverywhere(text)} className={css.withinBtn}>בכל הקטגוריות{found.more > 0 ? ` (עוד ${num(found.more)})` : ""}</button>}
            {everywhere === text && <button type="button" onClick={() => setEverywhere(null)} className={css.withinBtn}>רק ב״{activeCat}״</button>}
            {/* For a manager in this line too: a line of its own took the place of the first products, over the keyboard. */}
            {isManager && named.map(toCategory)}
          </div>
        )}
        {!searching && (c.categories.length > 0 ? (
          <div className={css.catLine}>
            <div ref={chips} role="group" aria-label="סינון לפי קטגוריה" className={css.catRow} style={{ display: "flex", gap: "0.45rem", flexWrap: wrapped ? "wrap" : "nowrap", overflowX: wrapped ? "visible" : "auto", maxHeight: wrapped ? "38vh" : undefined, overflowY: wrapped ? "auto" : undefined }}>
              {[{ category: "all", n: 0 }, ...visibleCats].map((x, i) => {
                const active = activeCat === x.category;
                const isAll = x.category === "all";
                return (
                  <button
                    key={x.category}
                    // Picking a category IS the other way out of the expanded
                    // list: the choice is made, so collapse back to the one-line strip.
                    onClick={() => { choose(x.category); setCatsExpanded(false); }}
                    aria-pressed={active}
                    // Pastel tint rotates per chip; "הכל" is the white reset
                    // chip; the active one is solid purple with white text.
                    className={cx(css.chip, isAll ? css.chipAll : CHIP_TINTS[(i - 1) % CHIP_TINTS.length], active && css.chipActive)}
                  >
                    {isAll ? "הכל" : <>{x.category} <span className={css.chipCount}>({x.n})</span></>}
                  </button>
                );
              })}
            </div>
            {!catsExpanded && catToggle}
          </div>
        ) : c.status !== "ready" && c.status !== "error" ? (
          // Their place, so that nothing jumps when they come.
          <div aria-hidden="true" className={`${css.catLine} kt-skel`}>
            <div className={css.catRow} style={{ display: "flex", gap: "0.45rem", overflow: "hidden" }}>
              {CHIP_TINTS.map((tint) => <span key={tint} className={cx(css.chip, tint, css.skelChip)} />)}
            </div>
          </div>
        ) : null)}
        {!ffLeanSticky && <div className={css.tools}>{belowBar}</div>}
      </div>
      {!searching && (
        <div className={css.phoneLine}>
          <span className={css.phoneCount} style={{ visibility: ready ? undefined : "hidden" }}><b>{countLabel(total)}</b>{vatIncluded ? " · כולל מע״מ" : ""}</span>
          {toolsButton()}
        </div>
      )}
      {ffLeanSticky && <div data-closed={toolsOpen ? undefined : ""} className={cx(css.tools, lean)} style={{ marginTop: 0, paddingBottom: "0.3rem" }}>{belowBar}</div>}

      {/* As long as the screen, or an answer of two products leaves nothing to scroll and the bar can not go up. */}
      <div ref={results} data-low={isManager && searching ? "" : undefined} style={{ minHeight: isManager && searching ? "100vh" : undefined }}>
        {/* The names of the products are h3. */}
        <h2 className={css.srOnly}>המוצרים</h2>
        <p role="status" className={css.srOnly}>{ready ? countLabel(total) : ""}</p>
        {c.offline && <p role="status" className={css.offline}>אין חיבור כרגע. מוצג הקטלוג מהביקור האחרון.</p>}
        {!isManager && named.length > 0 && (
          <div className={cx(css.fuzzy, css.named)}>
            {named.length === 1 ? "קטגוריה בשם הזה:" : "קטגוריות בשם הזה:"}
            {named.map(toCategory)}
          </div>
        )}
        {ready ? (
          total === 0 ? (
            <div className={css.panel}>
              <span aria-hidden="true" className={css.panelIcon}>🔍</span>
              {searching || bucket.key === "all" ? (
                <p className={css.panelText}>
                  לא נמצאו מוצרים{text ? ` עבור ״${text}״` : ""}. {/[a-z]/i.test(text)
                    ? "השמות בקטלוג כתובים בעברית: נסו למשל ״לגו״ או ״פוקימון״."
                    : "נסו לכתוב חלק מהשם — החיפוש יודע להשלים לבד."}
                </p>
              ) : (
                <>
                  <p className={css.panelText}>אין כאן מוצרים בטווח המחירים הזה.</p>
                  <button type="button" onClick={() => setBucketKey("all")} className={css.btnPrimary}>כל המחירים</button>
                </>
              )}
            </div>
          ) : (
            <>
              {found.fuzzy && (
                <div className={css.fuzzy}>
                  🔎 לא מצאנו התאמה מדויקת ל־״{text}״ — אלה המוצרים הכי דומים:
                </div>
              )}
              <Grid rows={found.rows} priceMap={c.priceMap} discount={c.discount} question={question} density={density} restored={restored} onOpen={open} />
            </>
          )
        ) : c.status === "error" ? (
          <div className={css.panel}>
            <span aria-hidden="true" className={cx(css.panelIcon, css.panelIconWarn)}>📡</span>
            <p className={cx(css.panelText, css.panelErr)}>טעינת הקטלוג נכשלה. בדקו את החיבור ונסו שוב.</p>
            <button onClick={() => void refreshCatalog("member", true)} className={css.btnPrimary}>נסו שוב</button>
          </div>
        ) : ffMobile ? (
          // Wave 5: skeleton cards — the page looks like the catalogue
          // immediately. Decorative only; the live region announces the load.
          <div aria-busy="true" data-density={density} className={css.grid} style={{ display: "grid", gridTemplateColumns: gridColumns(density) }}>
            <span className={css.srOnly} role="status">טוען מוצרים…</span>
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} aria-hidden="true" className={cx(css.skelCard, "kt-skel")}>
                <div className={css.skelImg} />
                <div className={css.skelLine} />
                <div className={cx(css.skelLine, css.skelShort)} />
                <div className={css.skelBtn} />
              </div>
            ))}
          </div>
        ) : (
          <p className={css.loadingText}>טוען מוצרים…</p>
        )}
      </div>
    </>
  );
});
export default Browse;

/** Wave 5: a quiet reminder of the minimum while the cart is still under it, and
 *  his fixed discount. By itself, so that a tap on "+" does not draw the page. */
function InfoRow({ discount }: { discount: number }) {
  const { loading } = useAuth();
  const { minOrder } = useShopSettings();
  const cart = useCart();
  const cartTotal = useMemo(() => cartSum(Object.values(cart)), [cart]);
  const below = ffMinVat && minOrder > 0 && cartTotal < minOrder;
  if (!below && !(discount > 0)) return null;
  return (
    <div className={css.infoRow}>
      {below && (
        <span className={css.infoPill} style={{ visibility: loading ? "hidden" : undefined }}>
          <span aria-hidden="true" className={css.infoDot} />
          מינימום הזמנה: ₪{num(minOrder)} · בעגלה: {ils(cartTotal)}
        </span>
      )}
      {discount > 0 && (
        <span className={cx(css.infoPill, css.infoPillMint)}>
          🎁 יש לכם הנחה קבועה של {discount}% — כל המחירים כבר מחושבים אחרי ההנחה
        </span>
      )}
    </div>
  );
}

/** The cards. Not drawn again while a letter is typed: the rows wait for the text. */
const Grid = memo(function Grid({ rows, priceMap, discount, question, density, restored, onOpen }: Pick<Catalog, "priceMap" | "discount"> & {
  rows: readonly CatalogRow[];
  question: string;
  density: GridDensity;
  restored: CatalogReturn | null;
  onOpen: OpenCard;
}) {
  const { isManager } = useAuth(), kit = useManagerKit(isManager);
  const { count, end } = usePages(question, rows.length, density, restored ? restored.pages * PAGE : 0);
  // Behind an open product there is no place yet: Catalog.tsx does it later.
  useLayoutEffect(() => (restored && productInAddress() === null ? hold(restored) : undefined), [restored]);
  return (
    <>
      <PaperNote shown={Math.min(count, rows.length)} total={rows.length} />
      <div data-density={density} className={css.grid} style={{ display: "grid", gridTemplateColumns: gridColumns(density) }}>
        {rows.slice(0, count).map((p, i) => (
          <ProductCard key={p.id} row={p} place={i} {...priceOf(p, { priceMap, discount })} discount={discount} onOpen={onOpen} typing={isManager} kit={kit}
            regular={kit && p.price !== null && priceMap.get(p.id)?.under ? regularPrice(p.id, p.price, priceMap, discount) : null} />
        ))}
      </div>
      <div ref={end} aria-hidden="true" />
      {count >= rows.length && rows.length > PAGE && (
        <div className={css.endNote}>
          <p className={css.endNoteInner}>
            זהו — רואים את כל {num(rows.length)} המוצרים ✔
          </p>
        </div>
      )}
    </>
  );
});

const cardOf = (id: string) => document.querySelector<HTMLElement>(`[data-pid="${CSS.escape(id)}"]`);
/** Where a card is on the screen now. */
export type Spot = Pick<CatalogReturn, "anchorId" | "anchorTop" | "scrollY">;
export const spotOf = (id: string): Spot => ({ anchorId: id, anchorTop: cardOf(id)?.getBoundingClientRect().top ?? 0, scrollY: window.scrollY });

/** Puts a card back where it was on the screen and keeps it there for a moment,
 *  while the cards around it get their real heights. Until he touches the page:
 *  then he has taken over. */
export function hold(t: Spot): () => void {
  const place = () => {
    const card = cardOf(t.anchorId);
    const off = card ? card.getBoundingClientRect().top - t.anchorTop : 0;
    // It was measured under a finger, which makes a card a few pixels smaller.
    if (Math.abs(off) > 8) window.scrollBy({ top: off, behavior: "instant" });
  };
  window.scrollTo({ top: t.scrollY, behavior: "instant" });
  place();
  const timers = [50, 120, 350, 700, 1200].map((ms) => window.setTimeout(place, ms));
  const events = ["wheel", "touchstart", "keydown", "pointerdown"] as const;
  const stop = () => {
    timers.forEach((x) => window.clearTimeout(x));
    events.forEach((e) => window.removeEventListener(e, stop));
  };
  events.forEach((e) => window.addEventListener(e, stop, { passive: true }));
  timers.push(window.setTimeout(stop, 1500));
  return stop;
}
