"use client";

// Shared product browser for the manager screens.
//
// Every admin screen that operates on products should show the WHOLE
// catalogue the way a customer sees it — grid, category chips, search,
// infinite scroll — instead of an empty box that only fills in after you
// type. Screens differ only in what each card offers, so they pass a
// `renderAction` for the bottom of the card and (optionally) a highlight.
//
// One implementation means the price screen and the collections screen can
// never drift apart in behaviour.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ProductImage from "../../components/ProductImage";
import { useFromTheStart } from "../../components/usePages";
import { inNameOrCode, searchPatterns } from "../../../lib/adminLists";
import { supabase } from "../../../lib/supabaseClient";
import { num, tokens } from "../../../lib/ui";
import { sanitizeQuery } from "../../../lib/searchRank";

export type BrowserProduct = {
  id: string;
  name: string;
  sku: string | null;
  price: number;
  category: string | null;
  picture_link: string;
  rotation_override: number | null;
};

const PAGE_SIZE = 24;
const PROD_COLS = "id,name,sku,price,category,picture_link,rotation_override";

/** What the browser is currently showing: the filter, and how many active
 *  products match it in the database (not just the pages loaded so far). */
export type BrowserFilter = { query: string; category: string; total: number; busy: boolean };

// The ONE place the browser's filter is decided. The grid, the count and the
// "add everything shown" fetch all ask through it, so what the manager sees and
// what a bulk action touches can never be two different sets.
function matching(query: string, category: string, columns: string, count?: "exact") {
  let q = supabase.from("products").select(columns, count && { count }).eq("is_active", true);
  if (category !== "all") q = q.eq("category", category);
  for (const word of searchPatterns(query)) q = q.or(inNameOrCode(word));
  // Some names are there twice: without the id, one of the two can fall between two pages.
  return q.order("name", { ascending: true }).order("id", { ascending: true });
}

/** Every product id the current filter matches, in the grid's own order.
 *  Pages of 1,000 (PostgREST's row cap) so a catalogue larger than that is
 *  still returned whole; today the active catalogue is under 900. */
export async function fetchAllMatchingIds(query: string, category: string): Promise<string[]> {
  const STEP = 1000;
  const ids: string[] = [];
  for (let from = 0; ; from += STEP) {
    const { data, error } = await matching(query, category, "id").range(from, from + STEP - 1);
    if (error) throw error;
    const rows = (data ?? []) as unknown as { id: string }[];
    for (const r of rows) ids.push(r.id);
    if (rows.length < STEP) break;
  }
  return ids;
}

export default function AdminProductBrowser({
  searchLabel,
  renderAction,
  highlight,
  stickyTop = "var(--kt-header-h, 96px)",
  onTotal,
  renderBulk,
}: {
  searchLabel: string;
  /** Bottom of each card — the screen's own action(s). */
  renderAction: (p: BrowserProduct) => React.ReactNode;
  /** Draw the card with an accent border (e.g. already in the collection). */
  highlight?: (p: BrowserProduct) => boolean;
  stickyTop?: number | string;
  /** How many there are; null = not known yet, or the server did not say. */
  onTotal?: (n: number | null) => void;
  /** An action over EVERYTHING the current filter matches, rendered right
   *  above the products. It receives the live filter so it can say "all 856"
   *  or "all 45 in סביבונים" — and pass exactly that filter to
   *  fetchAllMatchingIds. */
  renderBulk?: (f: BrowserFilter) => React.ReactNode;
}) {
  const [input, setInput] = useState("");
  /** What is on the screen, or on its way: the words, the category, and how far down. In one piece, so that
   *  another question always begins at its first page, and nobody asks for page 4 of a list that has two. */
  const [ask, setAsk] = useState({ query: "", cat: "all", page: 0 });
  const { query, cat: activeCat } = ask;
  const [categories, setCategories] = useState<{ category: string; n: number }[]>([]);
  const [products, setProducts] = useState<BrowserProduct[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [busy, setBusy] = useState(true);
  const [loadErr, setLoadErr] = useState(false);
  const [endReached, setEndReached] = useState(false);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // Once. If they do not come they are asked for again with the next question, or with "נסו שוב".
  const catsAsked = useRef(false);
  useEffect(() => {
    if (catsAsked.current) return;
    catsAsked.current = true;
    supabase.rpc("catalog_categories").then(({ data }) => {
      if (!data) catsAsked.current = false;
      else if (mountedRef.current) setCategories(data as { category: string; n: number }[]);
    });
  }, [ask]);

  useEffect(() => {
    const words = sanitizeQuery(input);
    const t = setTimeout(() => setAsk((a) => (a.query === words ? a : { ...a, query: words, page: 0 })), 350);
    return () => clearTimeout(t);
  }, [input]);

  // Only the answer to the last question counts: a slow one to the first letters
  // must not cover the list of the whole word, nor its number on the button that
  // adds everything.
  const askedRef = useRef(0);
  const load = useCallback(async () => {
    const no = ++askedRef.current;
    setBusy(true);
    const { data, count, error } = await matching(ask.query, ask.cat, PROD_COLS, "exact")
      .range(ask.page * PAGE_SIZE, ask.page * PAGE_SIZE + PAGE_SIZE - 1);
    if (!mountedRef.current || no !== askedRef.current) return;
    setLoadErr(!!error);
    setBusy(false);
    if (error) {
      // The products of the question before are not the answer to this one.
      if (ask.page === 0) { setProducts([]); setTotal(null); }
      return;
    }
    const rows = (data as unknown as BrowserProduct[]) ?? [];
    setProducts((prev) => {
      if (ask.page === 0) return rows;
      const seen = new Set(prev.map((p) => p.id));
      return [...prev, ...rows.filter((r) => !seen.has(r.id))];
    });
    setEndReached(rows.length < PAGE_SIZE);
    setTotal(count ?? 0);
  }, [ask]);

  useEffect(() => { load(); }, [load]);
  const again = () => setAsk((a) => ({ ...a }));
  useEffect(() => { onTotal?.(total); }, [total, onTotal]);

  // Asked from deep inside the list (the search and the categories stay in reach there), another question is answered from its first product.
  const barRef = useRef<HTMLDivElement | null>(null);
  const resultsRef = useRef<HTMLDivElement | null>(null);
  useFromTheStart(`${activeCat}|${query}`, barRef, resultsRef);

  const hasMore = !endReached && products.length < (total ?? 0);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !hasMore || busy || loadErr) return;
    const obs = new IntersectionObserver(
      (e) => { if (e.some((x) => x.isIntersecting)) { obs.disconnect(); setAsk((a) => ({ ...a, page: a.page + 1 })); } },
      { rootMargin: "700px" }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [hasMore, busy, loadErr, products.length]);

  // Server order = Rivhit group order (1, 2, 3 …), same as every catalogue.
  const orderedCats = useMemo(() => [...categories], [categories]);

  return (
    <>
      {/* minWidth: 0 is load-bearing, not tidiness. The category chip row below
          is a flex row of nowrap buttons; its min-content width is the sum of
          every chip, and a flex/grid item defaults to min-width:auto — meaning
          it refuses to shrink below that. Wherever this component is dropped
          inside a grid or flex parent, the parent inherits a ~1600px floor from
          the chips alone. On /admin/collections that widened the document to
          1588–1782px at EVERY viewport, and body{overflow-x:hidden} made the
          overflow unreachable: a blank white screen at 1024 and below, and the
          right-hand side simply cut off at 1440. The chips still scroll
          horizontally; they just no longer set the page width. */}
      <div ref={barRef} style={{ minWidth: 0, position: "sticky", top: stickyTop, zIndex: 40, background: "rgba(255,255,255,0.94)", backdropFilter: "blur(8px)", padding: "1rem 0" }}>
        <input
          type="search"
          aria-label={searchLabel}
          placeholder={`🔍 ${searchLabel}…`}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          style={{ width: "100%", fontFamily: tokens.assistant, fontSize: "1rem", padding: "0.8rem 1rem", borderRadius: 12, border: `1px solid ${tokens.border}`, background: tokens.surface, color: tokens.text }}
        />
        {categories.length > 0 && (
          <div role="group" aria-label="סינון לפי קטגוריה" style={{ display: "flex", minWidth: 0, gap: "0.5rem", overflowX: "auto", paddingBottom: "0.3rem", marginTop: "0.7rem" }}>
            {[{ category: "all", n: 0 }, ...orderedCats].map((c) => {
              const active = activeCat === c.category;
              return (
                <button
                  key={c.category}
                  onClick={() => setAsk((a) => (a.cat === c.category ? a : { ...a, cat: c.category, page: 0 }))}
                  aria-pressed={active}
                  style={{ whiteSpace: "nowrap", fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.82rem", padding: "0.45rem 1rem", minHeight: 44, borderRadius: 999, cursor: "pointer", border: `1px solid ${active ? "transparent" : tokens.border}`, background: active ? tokens.accent : "#fff", color: active ? "#fff" : tokens.body }}
                >
                  {c.category === "all" ? "הכל" : `${c.category} (${c.n})`}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div ref={resultsRef}>
      {/* Not in the bar above: on a small phone the two of them left no room for a single photo. */}
      {renderBulk && !!total && (
        <div style={{ marginBottom: "0.6rem" }}>
          {renderBulk({ query, category: activeCat, total, busy })}
        </div>
      )}
      {busy && products.length === 0 ? (
        <p style={{ fontFamily: tokens.assistant, color: tokens.dim, marginTop: "1.5rem" }}>טוען מוצרים…</p>
      ) : loadErr && products.length === 0 ? (
        <div style={{ textAlign: "center", marginTop: "1.5rem" }}>
          <p style={{ fontFamily: tokens.assistant, color: "#C0143C", marginBottom: "0.8rem" }}>הטעינה נכשלה.</p>
          <button onClick={again} style={retryBtn}>נסו שוב</button>
        </div>
      ) : products.length === 0 ? (
        <p style={{ fontFamily: tokens.assistant, color: tokens.dim, marginTop: "1.5rem" }}>
          לא נמצאו מוצרים{query ? ` עבור ״${query}״` : ""}.
        </p>
      ) : (
        <>
          {/* Pale while the answer to another question is on its way: these are still the products of the last one. */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(clamp(132px, 46%, 150px), 1fr))", gap: "1rem", marginTop: "1rem", opacity: busy && ask.page === 0 ? 0.5 : 1 }}>
            {products.map((p) => (
              <div
                key={p.id}
                className="kt-card"
                style={{ border: `1px solid ${highlight?.(p) ? "rgba(37,199,126,0.55)" : tokens.border}`, borderRadius: tokens.radiusCard, padding: "0.9rem", background: "#fff", boxShadow: tokens.shadowCard, display: "flex", flexDirection: "column", gap: "0.45rem" }}
              >
                <div style={{ position: "relative", width: "100%", aspectRatio: "1 / 1", borderRadius: 12, background: "#fff", border: `1px solid ${tokens.border}`, display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden", padding: 8 }}>
                  <ProductImage pictureLink={p.picture_link} name={p.name} rotation={p.rotation_override ?? 0} imgStyle={{ width: "100%", height: "100%", objectFit: "contain" }} />
                </div>
                {/* Clamped to three lines. Rivhit names run to 120 characters, and one
                    long name stretched its card to 453px against 300px for its
                    neighbours — which stretches the whole grid row. title keeps the
                    full name one hover away; the product page always shows it. */}
                <h3 style={{ fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.9rem", color: tokens.text, lineHeight: 1.25, minHeight: "2.3em", display: "-webkit-box", WebkitBoxOrient: "vertical", WebkitLineClamp: 3, overflow: "hidden", margin: 0 }} title={p.name}>{p.name}</h3>
                <div style={{ fontFamily: tokens.assistant, fontSize: "0.72rem", color: tokens.dim, textAlign: "right" }} dir="ltr">{p.sku || "—"}</div>
                {renderAction(p)}
              </div>
            ))}
          </div>

          <div ref={sentinelRef} aria-hidden="true" />
          {loadErr ? (
            <div style={{ textAlign: "center", marginTop: "1.5rem" }}>
              <p style={{ fontFamily: tokens.assistant, color: "#C0143C", marginBottom: "0.8rem" }}>טעינת המוצרים נכשלה.</p>
              <button onClick={again} style={retryBtn}>נסו שוב</button>
            </div>
          ) : hasMore || busy ? (
            <p style={{ textAlign: "center", fontFamily: tokens.assistant, color: tokens.dim, marginTop: "1.5rem" }}>טוען עוד מוצרים…</p>
          ) : products.length > PAGE_SIZE ? (
            <p style={{ textAlign: "center", fontFamily: tokens.assistant, color: tokens.dim, marginTop: "1.5rem" }}>
              זהו — כל {num(total ?? 0)} המוצרים ✔
            </p>
          ) : null}
        </>
      )}
      </div>
    </>
  );
}

const retryBtn: React.CSSProperties = {
  fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.9rem", color: tokens.text,
  background: "#fff", border: `1px solid ${tokens.border}`, padding: "0.6rem 1.3rem",
  minHeight: 44, borderRadius: 999, cursor: "pointer",
};
