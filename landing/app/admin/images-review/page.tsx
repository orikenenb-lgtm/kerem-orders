"use client";

// Manager-only image-straightening screen. Photos that carry an EXIF
// orientation tag are already straightened automatically by the rivhit-img
// proxy; this screen is for the rest — a photo shot crooked and saved with no
// tag, which NO automation can detect. The manager eyeballs the grid and taps
// a rotation; it saves to products.rotation_override (safe from the nightly
// sync) and the proxy re-renders that image upright everywhere on the site.

import { memo, useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import SiteHeader from "../../components/SiteHeader";
import SiteFooter from "../../components/SiteFooter";
import AdminFrame from "../components/AdminFrame";
import Answer, { type Said } from "../components/Answer";
import ProductImage, { type ProductImageStatus } from "../../components/ProductImage";
import { useFromTheStart } from "../../components/usePages";
import { countHe, searchPatterns } from "../../../lib/adminLists";
import { supabase } from "../../../lib/supabaseClient";
import { useAuth } from "../../../lib/auth";
import { featureFlags } from "../../../lib/featureFlags";
import { isDirectFallbackAllowed } from "../../../lib/imageFallback";
import { normRot } from "../../../lib/images";
import { num, tokens } from "../../../lib/ui";
import { toLogin } from "../../../lib/wanted";

type Row = {
  id: string;
  name: string;
  picture_link: string;
  rotation_override: number | null;
};

const PAGE_SIZE = 30;
const STEPS = [0, 90, 180, 270] as const;
const FAILED = "נעצר: היישור לא הצליח. נסו שוב בעוד כמה דקות.";

export default function ImagesReviewPage() {
  const router = useRouter();
  const { session, isManager, loading, confirmed } = useAuth();

  const [rows, setRows] = useState<Row[]>([]);
  /** null = not known yet. */
  const [total, setTotal] = useState<number | null>(null);
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(true);
  const [loadErr, setLoadErr] = useState(false);
  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  const [onlyFixed, setOnlyFixed] = useState(false);
  // Category filter, so the owner can straighten images one tidy category at
  // a time instead of wading through all 1,000 in one alphabetical soup.
  const [cat, setCat] = useState("all");
  const [cats, setCats] = useState<{ category: string; n: number }[]>([]);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [answer, setAnswer] = useState<Said | null>(null);
  /** The card that was saved a moment ago. */
  const [savedId, setSavedId] = useState<string | null>(null);
  const savedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [fixedCount, setFixedCount] = useState<number | null>(null);
  const [aiRunning, setAiRunning] = useState(false);
  const [aiMsg, setAiMsg] = useState("");
  const aiStopRef = useRef(false);
  // Async helpers resolve after navigation away — never setState then. Also
  // guards the AI-scan continuation after an in-flight invoke resolves
  // post-unmount, and the cleanup below stops the scan loop itself.
  // Strict Mode replays mount→cleanup→mount, so setup must re-arm mountedRef
  // or every post-request setState is dropped and the AI scan exits after its
  // first invoke. aiStopRef needs no re-arm here: runAiScan resets it itself.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; aiStopRef.current = true; clearTimeout(savedTimer.current); };
  }, []);

  useEffect(() => {
    if (loading) return;
    if (!session) toLogin(router);
    // Whoever may not be here is sent away by the server's answer, not by the memory of his last visit.
    else if (!isManager && confirmed) router.replace("/catalog");
  }, [loading, session, isManager, confirmed, router]);

  // count of already-corrected images (independent of the current filter)
  const loadFixedCount = useCallback(async () => {
    const { count, error } = await supabase
      .from("products")
      .select("id", { count: "exact", head: true })
      .eq("is_active", true)
      .not("rotation_override", "is", null)
      .neq("rotation_override", 0);
    if (!mountedRef.current || error) return;
    setFixedCount(count ?? 0);
  }, []);

  useEffect(() => {
    if (isManager) loadFixedCount();
  }, [isManager, loadFixedCount]);

  // The same category source every catalogue screen uses, sorted A-to-ת so
  // the list reads as organized rather than by whatever count happens to be.
  const loadCats = useCallback(() => {
    supabase.rpc("catalog_categories").then(({ data }) => {
      if (!mountedRef.current) return;
      const list = ((data ?? []) as { category: string; n: number }[])
        .filter((c) => c.category);
        // Server order = Rivhit group order — the SAME order the catalogue
        // and the product browser show, so the row reads identically everywhere.
      setCats(list);
    });
  }, []);
  useEffect(() => { if (isManager) loadCats(); }, [isManager, loadCats]);

  useEffect(() => {
    if (input === query) return; // nothing new was typed: he may have turned the page already
    const t = setTimeout(() => { setQuery(input); setPage(0); }, 350);
    return () => clearTimeout(t);
  }, [input, query]);

  // Another page, another category, another search: from the first photo.
  const barRef = useRef<HTMLDivElement | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  useFromTheStart(rows.length ? [cat, query, onlyFixed, page].join("|") : "", barRef, gridRef);

  // Generation guard: a slower earlier query (search/filter/page) must not
  // overwrite a newer one that already resolved, and nothing setState's after
  // unmount. Each load bumps the generation; a stale response is dropped.
  const loadGenRef = useRef(0);
  const load = useCallback(async () => {
    if (!isManager) return;
    const gen = ++loadGenRef.current;
    setBusy(true);
    let q = supabase
      .from("products")
      .select("id,name,picture_link,rotation_override", { count: "exact" })
      .eq("is_active", true)
      .neq("picture_link", "").not("picture_link", "like", "%/product-photos/%"); // an uploaded photo is upright and never turned (lib/images.ts)
    for (const word of searchPatterns(query)) q = q.ilike("name", word);
    if (cat !== "all") q = q.eq("category", cat);
    if (onlyFixed) q = q.not("rotation_override", "is", null).neq("rotation_override", 0);
    const { data, count, error } = await q
      .order("name", { ascending: true })
      .order("id", { ascending: true }) // some names are there twice
      .range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1);
    // Drop a superseded or post-unmount response before touching any state.
    if (gen !== loadGenRef.current || !mountedRef.current) return;
    if (error) { setLoadErr(true); setBusy(false); return; }
    setLoadErr(false);
    setRows((data as Row[]) ?? []);
    setTotal(count ?? 0);
    setBusy(false);
  }, [isManager, query, onlyFixed, cat, page]);

  useEffect(() => { load(); }, [load]);

  const setRotation = async (id: string, rot: number) => {
    const value = rot === 0 ? null : rot;
    setAnswer(null);
    setSavingId(id);
    const { data, error } = await supabase
      .from("products")
      // A manager's save is a person's decision: the automatic straightening
      // (detect-orientation) never overrides a photo marked like this.
      .update({ rotation_override: value, orient_human_ok: true, orient_ai_set: false })
      .eq("id", id)
      .select("id");
    if (!mountedRef.current) return; // navigated away mid-save — don't touch state
    setSavingId((now) => (now === id ? null : now));
    // His turn stays on the card, with the button to save it: only what is saved is written into the list.
    if (error || !data || data.length === 0) { setAnswer({ text: `״${rows.find((r) => r.id === id)?.name ?? ""}״: שמירת הסיבוב נכשלה, נסו שוב.`, bad: true }); return; }
    setRows((rs) => rs.map((r) => (r.id === id ? { ...r, rotation_override: value } : r)));
    setSavedId(id);
    clearTimeout(savedTimer.current);
    savedTimer.current = setTimeout(() => setSavedId(null), 2_500);
    loadFixedCount();
  };
  // Stable identity for the memoized cards (same pattern as fix-images):
  // aiMsg ticking during a scan must not re-render all 30 image cards.
  const setRotationRef = useRef(setRotation);
  useEffect(() => { setRotationRef.current = setRotation; });
  const onRotate = useCallback((id: string, deg: number) => { setRotationRef.current(id, deg); }, []);

  const stopAiScan = () => { aiStopRef.current = true; };

  // Drive the detect-orientation edge function in a loop until nothing is left
  // to scan, showing live progress. Each round scans a small batch so the tab
  // never blocks; the manager can stop anytime.
  const runAiScan = useCallback(async () => {
    aiStopRef.current = false;
    setAiRunning(true);
    setAiMsg("מתחיל סריקה…");
    let checked = 0, flipped = 0;
    try {
      for (let round = 0; round < 300; round++) {
        if (aiStopRef.current) { setAiMsg(`נעצר · נסרקו ${num(checked)}, סובבו ${num(flipped)}`); break; }
        const { data, error } = await supabase.functions.invoke("detect-orientation", { body: { limit: 20 } });
        if (!mountedRef.current) return;
        const d = (data ?? {}) as { checked?: number; flipped?: number; remaining?: number | null; error?: string };
        // What the function says about itself is English, and for whoever repairs it.
        if (error || d.error) { setAiMsg(FAILED); break; }
        checked += d.checked ?? 0; flipped += d.flipped ?? 0;
        setAiMsg(`נסרקו ${num(checked)} · סובבו ${num(flipped)} · נותרו ${num(d.remaining ?? 0)}`);
        loadFixedCount();
        if (!d.remaining || d.remaining <= 0) { setAiMsg(checked === 0 ? "✓ הסריקה הושלמה — אין תמונות חדשות לבדוק." : `✓ הסריקה הושלמה — ${flipped === 1 ? "סובבה תמונה אחת" : `סובבו ${num(flipped)} תמונות`} מתוך ${checked === 1 ? "אחת שנבדקה" : `${num(checked)} שנבדקו`}.`); break; }
        if ((d.checked ?? 0) === 0) { setAiMsg("נעצר: לא ניתן היה לקרוא את התמונות כרגע. נסו שוב בעוד כמה דקות."); break; }
      }
    } catch {
      if (mountedRef.current) setAiMsg(FAILED);
    } finally {
      if (mountedRef.current) {
        setAiRunning(false);
        load();
      }
    }
  }, [loadFixedCount, load]);

  const pages = Math.max(1, Math.ceil((total ?? 0) / PAGE_SIZE));

  if (loading || !session || !isManager) {
    if (featureFlags.ff_staff_fast) return <AdminFrame title="יישור תמונות" crumb="יישור תמונות" width={1100} />;
    return (
      <>
        <SiteHeader />
        <main id="main-content" tabIndex={-1} style={{ minHeight: "60vh", display: "flex", alignItems: "center", justifyContent: "center", fontFamily: tokens.assistant, color: tokens.dim }}>
          טוען…
        </main>
        <SiteFooter />
      </>
    );
  }

  return (
    <>
      <SiteHeader />
      <main id="main-content" tabIndex={-1} style={{ maxWidth: 1100, margin: "0 auto", padding: "clamp(1.25rem,4vw,2.5rem) clamp(1rem,4vw,2.5rem) 5rem" }}>
        {/* The head of AdminFrame.tsx, which stands here first: the title does not jump when the page is ready. */}
        <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.dim, marginBottom: "0.8rem" }}>
          <Link href="/admin/?tab=products" style={crumbLink}>ניהול</Link> · יישור תמונות
        </div>
        <h1 style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "clamp(1.5rem,4vw,2.2rem)", color: tokens.text }}>
          יישור תמונות
        </h1>

        <p style={{ fontFamily: tokens.assistant, color: tokens.body, marginTop: "0.5rem", lineHeight: 1.7, maxWidth: 720 }}>
          רוב התמונות מיושרות אוטומטית. כאן מסדרים תמונה שצולמה עקום — פשוט מסתכלים,
          ואם היא על הצד או הפוכה לוחצים על כפתורי הסיבוב עד שהיא ישרה בתצוגה
          המקדימה, ואז לוחצים <b>שמירה</b>. שום דבר לא משתנה באתר לפני השמירה;
          ביטול מחזיר את התמונה למצב השמור.{fixedCount !== null && <b> כבר תוקנו: {countHe(fixedCount, "תמונה אחת", "תמונות")}.</b>}
        </p>

        {/* Automatic straightening: reads the rotation the phone saved inside
            each new photo (EXIF) and applies it — see detect-orientation. */}
        <div style={{ marginTop: "1.1rem", background: "linear-gradient(120deg, rgba(138,63,252,0.08), rgba(37,199,126,0.08))", border: `1px solid ${tokens.border}`, borderRadius: 16, padding: "1rem 1.2rem", display: "flex", gap: "1rem", alignItems: "center", flexWrap: "wrap" }}>
          <div style={{ flex: "1 1 260px" }}>
            <div style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1rem", color: tokens.text }}>🔄 יישור אוטומטי</div>
            <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: aiMsg.startsWith("נעצר") ? "#C0143C" : tokens.body, marginTop: "0.25rem", lineHeight: 1.5 }}>
              {aiMsg || "המערכת קוראת מכל תמונה חדשה איך הטלפון הוחזק בצילום ומיישרת אותה לפי זה (קורה לבד כל רבע שעה). תמונות שתיקנתם ידנית לא ישתנו. אפשר לעצור בכל רגע (השאירו את החלון פתוח)."}
            </div>
          </div>
          <button
            onClick={aiRunning ? stopAiScan : runAiScan}
            style={{
              fontFamily: tokens.rubik, fontWeight: 800, fontSize: "0.9rem", minHeight: 44, padding: "0.7rem 1.5rem", borderRadius: 999,
              cursor: "pointer", whiteSpace: "nowrap",
              background: aiRunning ? "#fff" : tokens.accent, color: aiRunning ? tokens.body : "#fff",
              border: aiRunning ? `1px solid ${tokens.border}` : "none",
            }}
          >
            {aiRunning ? "⏹ עצירה" : "🔄 ליישר עכשיו"}
          </button>
        </div>

        <div ref={barRef} style={{ display: "flex", gap: "0.7rem", flexWrap: "wrap", alignItems: "center", margin: "1.2rem 0", position: "sticky", top: "var(--kt-header-h, 96px)", zIndex: 10, background: "rgba(255,255,255,0.94)", backdropFilter: "blur(8px)", padding: "0.6rem 0" }}>
          <input
            aria-label="חיפוש מוצר לפי שם"
            placeholder="🔍 חיפוש מוצר לפי שם"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            style={{ flex: "1 1 240px", fontFamily: tokens.assistant, fontSize: "1rem", padding: "0.7rem 0.9rem", borderRadius: 12, border: `1px solid ${tokens.border}`, background: tokens.surface, color: tokens.text }}
          />
          <label style={{ display: "flex", alignItems: "center", gap: "0.4rem", minHeight: 44, fontFamily: tokens.assistant, fontSize: "0.9rem", color: tokens.body, cursor: "pointer" }}>
            <input type="checkbox" checked={onlyFixed} onChange={(e) => { setOnlyFixed(e.target.checked); setPage(0); }} style={{ width: 18, height: 18 }} />
            רק תמונות שסובבו
          </label>
          <span style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.dim }}>
            {total === null ? "" : countHe(total, "תמונה אחת", "תמונות")}
          </span>
          {/* The category row, EXACTLY as the rest of the site draws it —
              the owner asked for the same look as the regular catalogue:
              pill buttons in Rivhit group order, scrolling sideways.
              minWidth:0 keeps the nowrap chips from setting the page width
              (the D-018 lesson). */}
          {cats.length > 0 && (
            <div role="group" aria-label="סינון לפי קטגוריה" style={{ flexBasis: "100%", display: "flex", minWidth: 0, gap: "0.5rem", overflowX: "auto", paddingBottom: "0.3rem", marginTop: "0.2rem" }}>
              {[{ category: "all", n: 0 }, ...cats].map((c) => {
                const active = cat === c.category;
                return (
                  <button
                    key={c.category}
                    onClick={() => { setCat(c.category); setPage(0); }}
                    aria-pressed={active}
                    style={{ whiteSpace: "nowrap", fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.82rem", minHeight: 44, padding: "0.45rem 1rem", borderRadius: 999, cursor: "pointer", border: `1px solid ${active ? "transparent" : tokens.border}`, background: active ? tokens.accent : "#fff", color: active ? "#fff" : tokens.body }}
                  >
                    {c.category === "all" ? "הכל" : `${c.category} (${num(c.n)})`}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {busy && rows.length === 0 ? (
          <p style={{ fontFamily: tokens.assistant, color: tokens.dim }}>טוען תמונות…</p>
        ) : loadErr ? (
          <div style={{ textAlign: "center", marginTop: "2rem" }}>
            <p style={{ fontFamily: tokens.assistant, color: "#C0143C", marginBottom: "0.8rem" }}>טעינת התמונות נכשלה.</p>
            <button onClick={() => { load(); if (!cats.length) loadCats(); }} style={ghostBtn}>נסו שוב</button>
          </div>
        ) : rows.length === 0 ? (
          <p style={{ fontFamily: tokens.assistant, color: tokens.dim, marginTop: "2rem" }}>לא נמצאו תמונות{query.trim() ? ` עבור ״${query.trim()}״` : ""}.</p>
        ) : (
          // Pale while another page is on its way: these are still the photos of the last one.
          <div ref={gridRef} style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))", gap: "1.2rem", opacity: busy ? 0.5 : 1 }}>
            {rows.map((r) => (
              <ImageCard key={r.id} row={r} saving={savingId === r.id} justSaved={savedId === r.id} onRotate={onRotate} />
            ))}
          </div>
        )}

        {pages > 1 && (
          <div style={{ display: "flex", justifyContent: "center", alignItems: "center", gap: "1rem", marginTop: "2rem" }}>
            <button onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={page === 0} style={{ ...ghostBtn, opacity: page === 0 ? 0.4 : 1 }}>→ הקודם</button>
            <span style={{ fontFamily: tokens.rubik, fontWeight: 700, color: tokens.body }}>עמוד {page + 1} מתוך {pages}</span>
            <button onClick={() => setPage((p) => Math.min(pages - 1, p + 1))} disabled={page >= pages - 1} style={{ ...ghostBtn, opacity: page >= pages - 1 ? 0.4 : 1 }}>הבא ←</button>
          </div>
        )}
      </main>
      <Answer said={answer} say={setAnswer} />
    </>
  );
}

// memo + stable onRotate: page-level state ticks (AI scan progress, savingId)
// must not re-render every card — each card owns an <img> whose remount
// would refetch.
const ImageCard = memo(function ImageCard({ row, saving, justSaved, onRotate }: { row: Row; saving: boolean; justSaved: boolean; onRotate: (id: string, deg: number) => void }) {
  // The preview turns clockwise (CSS), the proxy turns the saved number counter-clockwise (lib/images.ts): the sign changes on the way in and out.
  const saved = normRot(-(row.rotation_override ?? 0));
  // Preview-before-save: picking a rotation only changes the LOCAL preview.
  // Nothing touches the DB until the manager presses שמירה, and ביטול returns
  // to the saved state. (The old version wrote on every rotation click, so a
  // wrong press was live on the site for a moment before being corrected.)
  //
  // The preview requests the SAME plain w=480 variant the catalog caches and
  // rotates with CSS — the old per-click `w=360&rot=draft` variants forced the
  // proxy to re-decode the ~3MB original for every angle of every card, the
  // exact overload that made whole screenfuls of images fail.
  const [draft, setDraft] = useState(saved);
  const [status, setStatus] = useState<ProductImageStatus | undefined>();
  const [retryKey, setRetryKey] = useState(0);
  useEffect(() => { setDraft(saved); }, [saved]);
  const dirty = draft !== saved;
  // The untouched original is not turned like the photo in the shop, so nobody can judge it here.
  const direct = status?.phase === "loaded" && status.stage === "direct";
  const loaded = status?.phase === "loaded" && !direct;
  const failed = status?.phase === "failed" || direct;
  const controlsDisabled = saving || !loaded;

  return (
    <div style={{ border: `1px solid ${failed ? "rgba(192,20,60,0.45)" : dirty ? tokens.accent : tokens.border}`, borderRadius: 16, background: "#fff", padding: "0.8rem", display: "flex", flexDirection: "column", gap: "0.6rem", boxShadow: "0 6px 18px rgba(26,23,48,0.05)" }}>
      <div style={{ aspectRatio: "1 / 1", borderRadius: 12, border: `1px solid ${tokens.border}`, display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden", background: "#fff", fontSize: "2.4rem", padding: 8 }}>
        <ProductImage
          pictureLink={row.picture_link}
          name={row.name}
          rotation={0}
          retryKey={retryKey}
          onStatus={setStatus}
          imgStyle={{ maxWidth: "100%", maxHeight: "100%", width: "auto", height: "auto", transform: draft ? `rotate(${draft}deg) scale(${draft % 180 === 0 ? 1 : 0.78})` : undefined, transition: "transform 0.12s ease" }}
        />
      </div>
      <div style={{ fontFamily: tokens.assistant, fontSize: "0.82rem", color: tokens.text, minHeight: "2.4em", lineHeight: 1.3 }}>{row.name}</div>
      {failed && (
        // role="status" (polite) — see fix-images: a mass failure must not
        // fire a screenful of assertive alerts.
        <div role="status" style={{ fontFamily: tokens.assistant, fontSize: "0.82rem", color: "#C0143C", background: "rgba(192,20,60,0.07)", border: "1px solid rgba(192,20,60,0.25)", borderRadius: 10, padding: "0.5rem 0.6rem", lineHeight: 1.45 }}>
          <b>לא ניתן לבדוק את התמונה כי היא לא נטענה.</b>
          <div style={{ display: "flex", gap: "0.3rem", marginTop: "0.45rem", flexWrap: "wrap" }}>
            <button onClick={() => setRetryKey((k) => k + 1)} style={smallBtn}>↻ נסו שוב</button>
            {isDirectFallbackAllowed(row.picture_link) && (
              <a href={row.picture_link} target="_blank" rel="noopener noreferrer" style={{ ...smallBtn, textDecoration: "none", display: "inline-flex", alignItems: "center" }}>
                פתיחת המקור מרווחית ↗
              </a>
            )}
          </div>
        </div>
      )}
      {/* Each one turns the photo as he sees it now. As fixed angles they turned a photo that was put right before
          — two hundred phone photos — upside down with "ישר", and to the left with "↻ 90°". */}
      <div role="group" aria-label={`סיבוב עבור ${row.name}`} style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: "0.3rem" }}>
        {STEPS.map((deg) => {
          const turn = normRot(saved + deg), active = draft === turn;
          return (
            <button
              key={deg}
              onClick={() => setDraft(turn)}
              disabled={controlsDisabled}
              aria-pressed={active}
              title={deg === 0 ? "כמו שהתמונה עומדת עכשיו באתר" : `סיבוב ${deg}° עם כיוון השעון — תצוגה מקדימה בלבד עד שמירה`}
              style={{
                fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.78rem", lineHeight: 1.1,
                minHeight: 44, padding: "0.2rem 0", borderRadius: 10, cursor: controlsDisabled ? "default" : "pointer",
                border: `1px solid ${active ? "transparent" : tokens.border}`,
                background: active ? tokens.accent : "#fff", color: active ? "#fff" : tokens.body,
                opacity: controlsDisabled ? 0.6 : 1,
              }}
            >
              {deg === 0 ? "כמו עכשיו" : `↻ ${deg}°`}
            </button>
          );
        })}
      </div>
      {justSaved && !dirty && <p role="status" style={{ fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.85rem", color: "#1A7A4D", margin: 0 }}>✓ נשמר</p>}
      {dirty && (
        <div style={{ display: "flex", gap: "0.4rem", alignItems: "center" }}>
          <button
            onClick={() => onRotate(row.id, normRot(-draft))}
            disabled={controlsDisabled}
            style={{ flex: 1, fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.85rem", color: "#fff", background: "#1A7A4D", border: "none", minHeight: 44, padding: "0.5rem 0.8rem", borderRadius: 10, cursor: controlsDisabled ? "default" : "pointer", opacity: controlsDisabled ? 0.6 : 1 }}
          >
            {saving ? "שומר…" : "שמירה"}
          </button>
          <button
            onClick={() => setDraft(saved)}
            disabled={saving}
            style={{ fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.85rem", color: tokens.body, background: "#fff", border: `1px solid ${tokens.border}`, minHeight: 44, padding: "0.5rem 0.8rem", borderRadius: 10, cursor: saving ? "default" : "pointer" }}
          >
            ביטול
          </button>
        </div>
      )}
    </div>
  );
});

const ghostBtn = {
  fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.9rem", color: tokens.text,
  background: "#fff", border: `1px solid ${tokens.border}`, minHeight: 44, padding: "0.7rem 1.4rem",
  borderRadius: 999, cursor: "pointer",
} as const;

/** As big as a finger, and nothing around it moves. */
const crumbLink: React.CSSProperties = { color: tokens.accent, textDecoration: "none", display: "inline-block", padding: "0.8rem 0.6rem", margin: "-0.8rem -0.6rem" };
const smallBtn: React.CSSProperties = {
  fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.78rem",
  minHeight: 44, padding: "0.35rem 0.6rem", borderRadius: 9, border: `1px solid ${tokens.border}`,
  background: "#fff", color: tokens.body, cursor: "pointer",
};
