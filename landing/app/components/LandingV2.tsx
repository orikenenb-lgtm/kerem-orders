"use client";

import { useEffect, useState, type ComponentType } from "react";
import Link from "next/link";
import SiteHeader from "./SiteHeader";
import SiteFooter from "./SiteFooter";
import ProductImage from "./ProductImage";
import Reveal from "./premium/Reveal";
import HeroArt from "./home/HeroArt";
import { categoryEmoji, NEW_STOCK_CATEGORY, SALE_CATEGORIES } from "./home/categoryEmoji";
import { useHomeCatalog } from "./home/useHomeCatalog";
import styles from "./LandingV2.module.css";
import { useShopSettings } from "../../lib/siteSettings";
import { useAuth } from "../../lib/auth";
import type { FirstScreen } from "../../lib/catalogStore";
import { featureFlags } from "../../lib/featureFlags";
import { countLabel, num } from "../../lib/ui";
import {
  PHONE_DISPLAY,
  PHONE_TEL,
  BUSINESS_NAME,
  BUSINESS_TAGLINE,
} from "../../lib/config";

// Home page (behind ff_new_landing). 2026-11 premium redesign: a purple hero
// with a locally drawn toy scene, the REAL categories as pastel tiles, a small
// taste of real products, and the true ordering facts (minimum order from the
// DB, prices incl. VAT, phone). Every data block hides itself on error/empty —
// no placeholder data is ever shown as if it were real. Categories and products
// are already in the HTML of the last deploy (`first`) and correct themselves.

// Pastel tile fills, rotated in order. Light fills always carry ink text.
const TILE_TONES = [styles.toneLav, styles.toneMint, styles.toneSky, styles.tonePeach, styles.tonePink, styles.toneSun];

/** The work of a manager, in the place of the big purple picture. Until it is here its place is kept (lib/headGuard.ts knows him). */
let Home: ComponentType | null = null;
function Work({ wanted }: { wanted: boolean }) {
  const [, setHere] = useState(!!Home);
  useEffect(() => { if (wanted && !Home) void import("./home/ManagerHome").then((m) => { Home = m.default; setHere(true); }, () => { /* the menu above leads everywhere */ }); }, [wanted]);
  return <section className={styles.work}>{wanted && Home && <Home />}</section>;
}

export default function LandingV2({ first }: { first: FirstScreen }) {
  const { session, loading, isManager } = useAuth();
  const signedIn = !!session;
  // In the HTML nobody knows yet: both are there, and SignedInMark.tsx says which one is seen.
  const unknown = loading && !session;
  const forGuest = unknown ? styles.forGuest : "", forHim = unknown ? styles.forHim : "";

  // Display-only: the enforced value lives in the DB and is read again in the cart.
  const { minOrder } = useShopSettings();
  const { categories, products } = useHomeCatalog(first);

  // Guests browse the public catalogue (no prices); customers their own.
  const catalogBase = signedIn ? "/catalog/" : "/view/";
  const catHref = (name: string) => `${catalogBase}?cat=${encodeURIComponent(name)}`;
  // A customer's product has one page for every id. A guest's /p/<id>/ is generated
  // at deploy time (daily), and a product added since then would 404: so only for
  // the products of this very build, and the others lead to their category.
  const productHref = (p: { id: string; category: string }) =>
    signedIn ? `/product/?id=${p.id}`
      : featureFlags.ff_public_product_pages && first.rows.some((r) => r.id === p.id) ? `/p/${p.id}/`
        : p.category ? catHref(p.category) : catalogBase;

  const catList = Array.isArray(categories) ? categories : [];
  const newStock = catList.find((c) => c.category === NEW_STOCK_CATEGORY);
  const sale = SALE_CATEGORIES.map((name) => catList.find((c) => c.category === name)).find(Boolean);
  const minOrderText = (
    <span className={styles.num}>₪{num(minOrder)}</span>
  );

  return (
    <>
      <SiteHeader />
      <main id="main-content" tabIndex={-1} className={styles.main}>
        {/* ---------------- HERO ---------------- */}
        {(isManager || unknown) && <Work wanted={isManager} />}
        {!isManager && <section className={`${styles.hero} ${unknown ? styles.notForManager : ""}`} aria-labelledby="home-title">
          <div className={styles.heroText}>
            <p className={styles.eyebrow}>
              <span aria-hidden="true">🚚</span> ללקוחות עסקיים · משלוח לכל הארץ
            </p>
            <h1 id="home-title" className={styles.title}>
              <span className={styles.brand}>{BUSINESS_NAME}</span>{" "}
              <span className={styles.tagline}>{BUSINESS_TAGLINE}</span>
            </h1>
            <p className={styles.lead}>
              קטלוג צעצועים ומתנות לחנויות ולעסקים: צופים במוצרים, מזמינים אונליין, וכל המחירים כוללים מע״מ.
            </p>

            <div className={styles.actions}>
              {(signedIn || unknown) && (
                <Link href="/catalog" className={`${styles.btn} ${styles.btnPrimary} ${forHim}`}>
                  לקטלוג
                </Link>
              )}
              {!signedIn && (
                <>
                  <Link href="/login" className={`${styles.btn} ${styles.btnPrimary} ${forGuest}`}>
                    התחברות
                  </Link>
                  <Link href="/register" className={`${styles.btn} ${styles.btnGhost} ${forGuest}`}>
                    פתיחת חשבון
                  </Link>
                </>
              )}
            </div>

            <div className={styles.heroLinks}>
              {!signedIn && featureFlags.ff_rivhit_express && (
                // The door for existing Rivhit customers (ExpressForm).
                <Link href="/login/?tab=express" className={`${styles.heroLink} ${forGuest}`}>
                  כבר קונים אצלנו? כניסה מהירה עם ח״פ או טלפון ←
                </Link>
              )}
              {!signedIn && (
                <Link href="/view" className={`${styles.heroLink} ${forGuest}`}>
                  לצפייה בקטלוג — בלי צורך בחשבון ←
                </Link>
              )}
            </div>
          </div>

          <div className={styles.heroArt}>
            <HeroArt />
          </div>
        </section>}

        {/* ---------------- HIGHLIGHTS (only real categories) ---------------- */}
        {/* While the category list is still loading, hold the row's space so
            the sections below do not jump down when it arrives (it is the
            first thing under the hero; measured CLS 0.09–0.10 on phones). */}
        {categories === null && (
          <section className={styles.section} aria-hidden="true">
            <div className={styles.highlights}>
              <span className={`${styles.highlight} ${styles.skeleton} ${styles.highlightSkel}`} />
              <span className={`${styles.highlight} ${styles.skeleton} ${styles.highlightSkel}`} />
            </div>
          </section>
        )}
        {(newStock || sale) && (
          <section className={styles.section} aria-label="חדש במלאי ומבצעים">
            <Reveal>
              <div className={styles.highlights}>
                {newStock && (
                  <Link href={catHref(newStock.category)} className={`${styles.highlight} ${styles.highlightNew}`}>
                    <span className={styles.highlightEmoji} aria-hidden="true">🆕</span>
                    <span className={styles.highlightBody}>
                      <span className={styles.highlightTitle}>חדש במלאי</span>
                      <span className={styles.highlightSub}>{countLabel(newStock.n)} בקטגוריה <span className={styles.num}>״{newStock.category}״</span></span>
                    </span>
                    <span className={styles.highlightArrow} aria-hidden="true">←</span>
                  </Link>
                )}
                {sale && (
                  <Link href={catHref(sale.category)} className={`${styles.highlight} ${styles.highlightSale}`}>
                    <span className={styles.highlightEmoji} aria-hidden="true">🏷️</span>
                    <span className={styles.highlightBody}>
                      <span className={styles.highlightTitle}>מבצעים</span>
                      <span className={styles.highlightSub}>{countLabel(sale.n)} בקטגוריה <span className={styles.num}>״{sale.category}״</span></span>
                    </span>
                    <span className={styles.highlightArrow} aria-hidden="true">←</span>
                  </Link>
                )}
              </div>
            </Reveal>
          </section>
        )}

        {/* ---------------- CATEGORIES ---------------- */}
        {categories !== "error" && !(Array.isArray(categories) && categories.length === 0) && (
          <section className={styles.section} aria-labelledby="home-cats">
            <Reveal>
              <div className={styles.sectionHead}>
                <h2 id="home-cats" className={styles.h2}>קטגוריות</h2>
                <p className={styles.sectionSub}>בוחרים קטגוריה ונכנסים ישר למוצרים שלה</p>
              </div>
              {categories === null ? (
                <div className={styles.catGrid} role="status">
                  <span className={styles.srOnly}>טוען קטגוריות…</span>
                  {Array.from({ length: 8 }, (_, i) => (
                    <span key={i} className={`${styles.catTile} ${styles.skeleton}`} aria-hidden="true" />
                  ))}
                </div>
              ) : (
                <ul className={styles.catGrid}>
                  {/* The place is the key: when the order changes, a phone holds on to the tile that stood first, and
                      the strip would open somewhere in the middle. */}
                  {categories.map((c, i) => (
                    <li key={i} className={styles.catItem}>
                      <Link href={catHref(c.category)} className={`${styles.catTile} ${TILE_TONES[i % TILE_TONES.length]}`}>
                        <span className={styles.catEmoji} aria-hidden="true">{categoryEmoji(c.category)}</span>
                        <span className={styles.catName}>{c.category}</span>
                        <span className={styles.catCount}>{countLabel(c.n)}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Reveal>
          </section>
        )}

        {/* ---------------- PRODUCT SHOWCASE (public data, no prices) ---------------- */}
        {products !== "error" && !(Array.isArray(products) && products.length === 0) && (
          <section className={styles.section} aria-labelledby="home-products">
            <Reveal>
              <div className={styles.sectionHead}>
                <h2 id="home-products" className={styles.h2}>הצצה לקטלוג</h2>
                <Link href={signedIn ? "/catalog" : "/view"} className={styles.moreLink}>
                  לכל הקטלוג ←
                </Link>
              </div>
              {products === null ? (
                <div className={styles.prodGrid} role="status">
                  <span className={styles.srOnly}>טוען מוצרים…</span>
                  {Array.from({ length: 4 }, (_, i) => (
                    <span key={i} className={styles.prodCard} aria-hidden="true">
                      <span className={`${styles.prodFrame} ${styles.skeleton}`} />
                      <span className={`${styles.skelLine} ${styles.skeleton}`} />
                    </span>
                  ))}
                </div>
              ) : (
                <ul className={styles.prodGrid}>
                  {products.map((p) => (
                    <li key={p.id} className={styles.catItem}>
                      {/* No look ahead: eight pages that nobody has asked for. */}
                      <Link href={productHref(p)} prefetch={false} className={styles.prodCard}>
                        <span className={styles.prodFrame}>
                          <ProductImage pictureLink={p.picture_link} name={p.name} rotation={p.rotation_override} width={480} />
                        </span>
                        <span className={styles.prodName}>{p.name}</span>
                        {p.category && <span className={styles.prodCat}>{p.category}</span>}
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Reveal>
          </section>
        )}

        {/* ---------------- HOW IT WORKS (verified facts only) ---------------- */}
        <section className={styles.section} aria-labelledby="home-how">
          <Reveal>
            <div className={styles.sectionHead}>
              <h2 id="home-how" className={styles.h2}>איך מזמינים?</h2>
            </div>
            <ol className={styles.steps}>
              <li className={`${styles.step} ${styles.toneLav}`}>
                <span className={styles.stepNum} aria-hidden="true">1</span>
                <span className={styles.stepTitle}>פותחים חשבון</span>
                <span className={styles.stepText}>נרשמים באתר כלקוח עסקי — ואז רואים את הקטלוג עם המחירים.</span>
              </li>
              <li className={`${styles.step} ${styles.toneMint}`}>
                <span className={styles.stepNum} aria-hidden="true">2</span>
                <span className={styles.stepTitle}>מזמינים אונליין</span>
                <span className={styles.stepText}>בוחרים מוצרים מהקטלוג ושולחים הזמנה מהאתר.</span>
              </li>
              <li className={`${styles.step} ${styles.toneSun}`}>
                <span className={styles.stepNum} aria-hidden="true">3</span>
                <span className={styles.stepTitle}>
                  <span aria-hidden="true">🛒 </span>מינימום הזמנה: {minOrderText}
                </span>
                <span className={styles.stepText}>
                  <span aria-hidden="true">🧾 </span>כל המחירים כוללים מע״מ
                </span>
              </li>
              <li className={`${styles.step} ${styles.toneSky}`}>
                <span className={styles.stepNum} aria-hidden="true">4</span>
                <span className={styles.stepTitle}>משלוח לכל הארץ</span>
                <span className={styles.stepText}>יש שאלה? מתקשרים אלינו.</span>
              </li>
            </ol>
          </Reveal>
        </section>

        {/* ---------------- CONTACT ---------------- */}
        <section className={styles.section} aria-label="יצירת קשר">
          <Reveal>
            <div className={styles.contact}>
              <p className={styles.contactText}>להזמנות ושאלות — דברו איתנו</p>
              <a href={`tel:${PHONE_TEL}`} className={`${styles.btn} ${styles.btnPrimary} ${styles.phone}`}>
                <span aria-hidden="true">📞</span>
                <span className={styles.srOnly}>להזמנות ושאלות:</span>
                <span dir="ltr">{PHONE_DISPLAY}</span>
              </a>
            </div>
            <p className={styles.quietLinks}>
              {/* The statement page must stay reachable (IS 5568) even though the
                  floating widget was removed — a quiet text link, not a button. */}
              <Link href="/accessibility" className={styles.quietLink}>
                הצהרת נגישות
              </Link>
              {/* The crawlable route to every public product page (ff_public_product_pages). */}
              {featureFlags.ff_public_product_pages && (
                <>
                  <span aria-hidden="true"> · </span>
                  {/* No look ahead: that page is a list of every product. */}
                  <Link href="/p/" prefetch={false} className={styles.quietLink}>
                    כל המוצרים
                  </Link>
                </>
              )}
            </p>
          </Reveal>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
