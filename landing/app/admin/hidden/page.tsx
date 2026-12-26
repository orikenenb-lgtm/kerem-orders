"use client";

// Manager screen: hide things from the site, whatever Rivhit says.
//
// The Rivhit sync was checked end to end and is doing its job — every active
// product is rewritten on each 15-minute run, and anything that stops coming
// back from Item.List is deactivated. But a product the owner considers gone
// can still be reported by Rivhit as sellable (a finished line whose stock was
// zeroed still returns with a price), and then it stays on the site forever.
//
// This screen is the override. It writes hidden_manually, and a database
// trigger forces is_active = false on every write to that row — so the next
// sync cannot bring the product back. Nothing is deleted: un-hiding restores
// the product immediately, and the sync corrects it from there.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import SiteHeader from "../../components/SiteHeader";
import SiteFooter from "../../components/SiteFooter";
import AdminFrame from "../components/AdminFrame";
import Answer, { type Said } from "../components/Answer";
import { useTapGuard } from "../quotes/components/tapGuard";
import { countHe, hasWords, inNameOrCode, searchPatterns } from "../../../lib/adminLists";
import { supabase } from "../../../lib/supabaseClient";
import { useAuth } from "../../../lib/auth";
import { tokens, ils, num } from "../../../lib/ui";
import { sanitizeQuery } from "../../../lib/searchRank";
import { toLogin } from "../../../lib/wanted";

type Row = { id: string; name: string; category: string | null; sku: string | null; price: number | string | null };
type Cat = { category: string; n: number };
type Group = { group_id: number; name: string; products: number; active: number; hidden: boolean };
/** The answer to one search: the first products, and how many there are. */
type Found = { query: string; rows: Row[]; total: number; failed: boolean };
const FIRST = 30;

export default function HiddenAdminPage() {
  const router = useRouter();
  const { session, isManager, loading, confirmed } = useAuth();

  const [cats, setCats] = useState<Cat[]>([]);
  const [hidden, setHidden] = useState<Row[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [found, setFound] = useState<Found | null>(null);
  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(true);
  /** The lists are here. Until then nothing is "0", and "nothing is hidden" is not said. */
  const [known, setKnown] = useState(false);
  const [working, setWorking] = useState<string | null>(null);
  const [answer, setAnswer] = useState<Said | null>(null);
  const [err, setErr] = useState("");
  /** Something was hidden or brought back: the search is asked again. */
  const [round, setRound] = useState(0);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    if (loading) return;
    if (!session) toLogin(router);
    // Whoever may not be here is sent away by the server's answer, not by the memory of his last visit.
    else if (!isManager && confirmed) router.replace("/catalog");
  }, [loading, session, isManager, confirmed, router]);

  useEffect(() => {
    const words = sanitizeQuery(input);
    const t = setTimeout(() => setQuery(words.length < 2 ? "" : words), 350); // one letter is no question yet
    return () => clearTimeout(t);
  }, [input]);

  // `busy` starts true, so the FIRST load has nothing to announce — only a
  // manual retry needs the spinner turned back on. Keeping setBusy out of the
  // synchronous path means the mount effect never setStates before its first
  // await, which is the cascading-render pattern the lint rule is about.
  const loadNo = useRef(0);
  const load = useCallback(async (showSpinner = false): Promise<boolean> => {
    if (!isManager) return false;
    if (showSpinner) setBusy(true);
    const no = ++loadNo.current;
    const [c, h, g] = await Promise.all([
      supabase.rpc("catalog_categories"),
      supabase.rpc("hidden_products"),
      supabase.rpc("catalog_groups"),
    ]);
    // Asked again meanwhile: this answer does not know what was hidden last.
    if (!mountedRef.current || no !== loadNo.current) return true;
    if (c.error || h.error || g.error) {
      // Never render an empty screen that reads like "nothing is hidden" when
      // the truth is "we could not ask".
      setErr("טעינת הנתונים נכשלה. בדקו את החיבור ונסו שוב.");
      setBusy(false);
      return false;
    }
    setErr("");
    setCats((c.data as Cat[]) ?? []);
    setHidden((h.data as Row[]) ?? []);
    setGroups((g.data as Group[]) ?? []);
    setKnown(true);
    setBusy(false);
    return true;
  }, [isManager]);

  useEffect(() => { load(); }, [load]);

  // Product search runs over ACTIVE products only — a hidden one already has
  // its own list below, and showing it in both places invites double-clicking.
  useEffect(() => {
    let alive = true;
    (async () => {
      if (!query) return;
      let q = supabase.from("products").select("id,name,category,sku,price", { count: "exact" }).eq("is_active", true);
      for (const word of searchPatterns(query)) q = q.or(inNameOrCode(word));
      const { data, count, error } = await q.order("name").order("id").limit(FIRST);
      if (alive && mountedRef.current) setFound({ query, rows: (data as Row[] | null) ?? [], total: count ?? 0, failed: !!error });
    })();
    return () => { alive = false; };
  }, [query, round]);

  /** What the server said about one action. A failure is a failure in Hebrew, and never in green. */
  const say = async (error: unknown, text: string) => {
    setWorking(null);
    setAnswer(error ? { text: "הפעולה נכשלה. בדקו את החיבור ונסו שוב.", bad: true } : { text, bad: false });
    if (error) return;
    setRound((n) => n + 1);
    if (!(await load()) && mountedRef.current) setAnswer({ text: `${text} הרשימות כאן עוד לא התעדכנו — רעננו את הדף.`, bad: true });
  };

  const hideProduct = async (p: Row, hide: boolean) => {
    setWorking(p.id); setAnswer(null);
    const { error } = await supabase.rpc("set_product_hidden", { p_product: p.id, p_hidden: hide });
    if (!mountedRef.current) return;
    // From one list to the other at once: with the same button still beside it, it looked as if nothing had happened.
    if (!error) {
      setHidden((all) => [...all.filter((r) => r.id !== p.id), ...(hide ? [p] : [])]);
      if (hide) setFound((f) => f && { ...f, rows: f.rows.filter((r) => r.id !== p.id), total: f.total - 1 });
    }
    say(error, hide ? `״${p.name}״ הוסתר מהאתר.` : `״${p.name}״ חזר לאתר.`);
  };

  /** One touch while scrolling took 145 products off the shop. Bringing back harms nobody and does not ask. */
  const mayHide = (what: string, n: number) =>
    window.confirm(`להסתיר מהאתר את ${what} (${countHe(n, "מוצר אחד", "מוצרים")})? הלקוחות יפסיקו לראות ${n === 1 ? "אותו" : "אותם"} מיד. אפשר להחזיר בכל רגע.`);

  // The permanent switch: a Rivhit GROUP the owner no longer sells. Hiding by
  // group survives every sync AND catches products that arrive into the group
  // later, which hiding one category name cannot do.
  const hideGroup = async (g: Group, hide: boolean) => {
    if (hide && !mayHide(`כל הקבוצה ״${g.name}״`, g.active)) return;
    setWorking(`g${g.group_id}`); setAnswer(null);
    const { error } = await supabase.rpc("set_group_hidden", { p_group: g.group_id, p_hidden: hide });
    if (!mountedRef.current) return;
    say(error, hide ? `קבוצה ${g.group_id} (${g.name}) הוסתרה — היא לא תחזור גם אחרי עדכון.`
                    : `קבוצה ${g.group_id} (${g.name}) חזרה לאתר.`);
  };

  const hideCategory = async ({ category, n }: Cat, hide: boolean) => {
    if (hide && !mayHide(`כל הקטגוריה ״${category}״`, n)) return;
    setWorking(category); setAnswer(null);
    const { data, error } = await supabase.rpc("set_category_hidden", { p_category: category, p_hidden: hide });
    if (!mountedRef.current) return;
    say(error, `הקטגוריה ״${category}״ ${hide ? "הוסתרה" : "חזרה"} — ${countHe(Number(data) || 0, "מוצר אחד", "מוצרים")}.`);
  };

  // Categories that exist ONLY as hidden rows: once every product in a category
  // is hidden the category vanishes from catalog_categories(), so without this
  // there would be no way to put it back.
  const hiddenCats = useMemo(() => {
    const live = new Set(cats.map((c) => c.category));
    const m = new Map<string, number>();
    for (const r of hidden) {
      const k = (r.category || "").trim();
      if (!k || live.has(k)) continue;
      m.set(k, (m.get(k) ?? 0) + 1);
    }
    return [...m.entries()].map(([category, n]) => ({ category, n })).sort((a, b) => b.n - a.n);
  }, [cats, hidden]);

  // A search looks everywhere on this screen: in the shop (the server), and in
  // the lists that are here. Nothing typed = all of them.
  const shownGroups = groups.filter((g) => hasWords(`${g.name} ${g.group_id}`, query));
  const shownCats = cats.filter((c) => hasWords(c.category, query));
  const shownHiddenCats = hiddenCats.filter((c) => hasWords(c.category, query));
  const shownHidden = hidden.filter((p) => hasWords(`${p.name} ${p.sku ?? ""} ${p.category ?? ""}`, query));
  // Results belong to the CURRENT query: a stale list never flashes while a
  // new search is in flight.
  const hit = query && found?.query === query ? found : null;
  const things = hit && [
    hit.total > 0 && `${countHe(hit.total, "מוצר אחד", "מוצרים")} באתר`,
    shownHidden.length > 0 && countHe(shownHidden.length, "מוצר מוסתר אחד", "מוצרים מוסתרים"),
    shownGroups.length > 0 && countHe(shownGroups.length, "קבוצה אחת", "קבוצות"),
    shownCats.length + shownHiddenCats.length > 0 && countHe(shownCats.length + shownHiddenCats.length, "קטגוריה אחת", "קטגוריות"),
  ].filter(Boolean).join(" · ");
  // The row under the finger went away, and the next one came with the same button.
  const guard = useTapGuard(known ? `${hidden.length} ${hit?.rows.length ?? 0} ${groups.map((g) => Number(g.hidden)).join("")}` : null);

  if (loading || !isManager) return <AdminFrame title="הסתרה מהאתר" crumb="הסתרה מהאתר" width={1000} />;

  const foundPart = hit && hit.total > 0 && (
    <section style={{ marginTop: "1.4rem" }}>
      <h2 style={sectionH}>מוצרים שנמצאו ({num(hit.total)})</h2>
      {hit.total > hit.rows.length && (
        <p style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.body, marginBottom: "0.6rem" }}>
          מוצגים {num(hit.rows.length)} הראשונים. כדי למצוא את האחרים מוסיפים עוד מילה.
        </p>
      )}
      <div style={{ display: "grid", gap: "0.5rem" }}>
        {hit.rows.map((p) => (
          <div key={p.id} style={rowBox}>
            <div style={{ flex: 1, minWidth: 170 }}>
              <div style={{ fontFamily: tokens.assistant, fontWeight: 700, fontSize: "0.9rem", color: tokens.text }}>{p.name}</div>
              <div style={{ fontFamily: tokens.assistant, fontSize: "0.78rem", color: tokens.dim }}>
                {p.category || "בלי קטגוריה"} · <span dir="ltr">{p.sku || "—"}</span> · {ils(Number(p.price) || 0)}
              </div>
            </div>
            <button onClick={() => hideProduct(p, true)} disabled={working === p.id} style={dangerBtn}>
              {working === p.id ? "…" : "הסתרה"}
            </button>
          </div>
        ))}
      </div>
    </section>
  );

  const groupsPart = (!query || shownGroups.length > 0) && (
    <section style={{ marginTop: "1.6rem" }}>
      <h2 style={sectionH}>
        קבוצות רווחית — מה מופיע באתר{known && !query ? ` (${num(groups.filter((g) => !g.hidden).length)} מתוך ${num(groups.length)})` : ""}
      </h2>
      {!query && (
        <div style={{ background: tokens.surface, border: `1px solid ${tokens.border}`, borderRadius: 12, padding: "0.8rem 1rem", marginBottom: "0.8rem" }}>
          <p style={{ fontFamily: tokens.assistant, fontSize: "0.88rem", color: tokens.body, margin: 0, lineHeight: 1.6 }}>
            <strong>זו אותה רשימה שמסמנים ברווחית עם קוד המנהל</strong> — רק שכאן היא שולטת על האתר.
            וי = הקבוצה נמכרת באתר. בלי וי = היא לא מופיעה, <strong>וגם לא תחזור אחרי עדכון</strong>,
            וגם מוצר חדש שייכנס אליה בעתיד לא יופיע.
          </p>
          <p style={{ fontFamily: tokens.assistant, fontSize: "0.82rem", color: tokens.dim, margin: "0.5rem 0 0", lineHeight: 1.6 }}>
            רווחית לא מעבירה לאתר את הסימון שלכם. לכן מסמנים כאן פעם אחת, וזה נשמר.
          </p>
          {groups.some((g) => g.hidden && g.products > 0 && g.group_id !== 999 && g.group_id !== 9999) && (
            <p style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: "#B45309", margin: "0.6rem 0 0", lineHeight: 1.6 }}>
              <strong>שימו לב:</strong> קבוצה בלי וי כאן לא תופיע גם אם מסמנים אותה ברווחית ולוחצים ״עדכון עכשיו״ —
              הסימון ברווחית לא מגיע לאתר. כרגע בלי וי:{" "}
              {groups.filter((g) => g.hidden && g.products > 0 && g.group_id !== 999 && g.group_id !== 9999).map((g) => `${g.name} (${num(g.products)})`).join(", ")}.
            </p>
          )}
        </div>
      )}
      {busy && <p role="status" style={{ fontFamily: tokens.assistant, color: tokens.dim }}>טוען…</p>}
      <div style={{ display: "grid", gap: "0.4rem" }}>
        {shownGroups.map((g) => {
          const on = !g.hidden;
          const busyHere = working === `g${g.group_id}`;
          return (
            <label
              key={g.group_id}
              style={{ ...rowBox, cursor: busyHere ? "wait" : "pointer", background: on ? "#fff" : "rgba(0,0,0,0.03)", borderColor: on ? tokens.border : "rgba(192,20,60,0.25)" }}
            >
              <input
                type="checkbox"
                checked={on}
                disabled={busyHere}
                onChange={() => hideGroup(g, on)}
                aria-label={`${g.name} — קבוצה ${g.group_id} — ${on ? "מופיעה באתר" : "לא מופיעה"}`}
                style={{ width: 22, height: 22, flexShrink: 0, accentColor: "#1A7A4D", cursor: busyHere ? "wait" : "pointer" }}
              />
              <div style={{ flex: 1, minWidth: 150 }}>
                <div style={{ fontFamily: tokens.assistant, fontWeight: 700, fontSize: "0.9rem", color: on ? tokens.text : tokens.dim }}>
                  {g.name} <span style={{ fontWeight: 400, color: tokens.dim }}>· קבוצה {g.group_id}</span>
                </div>
                <div style={{ fontFamily: tokens.assistant, fontSize: "0.78rem", color: tokens.dim }}>
                  {on
                    ? `${countHe(g.active, "מוצר אחד", "מוצרים")} באתר מתוך ${num(g.products)}`
                    : `לא מופיעה · ${countHe(g.products, "מוצר אחד שמור", "מוצרים שמורים")}, אפשר להחזיר בכל רגע`}
                </div>
              </div>
              <span style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "0.75rem", whiteSpace: "nowrap", padding: "0.25rem 0.6rem", borderRadius: 999, color: on ? "#1A7A4D" : "#C0143C", background: on ? "rgba(37,199,126,0.12)" : "rgba(192,20,60,0.08)" }}>
                {busyHere ? "…" : on ? "מופיעה" : "מוסתרת"}
              </span>
            </label>
          );
        })}
      </div>
    </section>
  );

  const catsPart = (!query || shownCats.length > 0) && (
    <section style={{ marginTop: "1.6rem" }}>
      <h2 style={sectionH}>קטגוריות באתר{known ? ` (${num(shownCats.length)})` : ""}</h2>
      <p style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.dim, marginBottom: "0.6rem" }}>
        הסתרת קטגוריה מסתירה את כל המוצרים שבה, והיא נעלמת מרשימת הקטגוריות בקטלוג.
      </p>
      {busy && <p role="status" style={{ fontFamily: tokens.assistant, color: tokens.dim }}>טוען…</p>}
      <div style={{ display: "grid", gap: "0.5rem" }}>
        {shownCats.map((c) => (
          <div key={c.category} style={rowBox}>
            <div style={{ flex: 1, minWidth: 150, fontFamily: tokens.assistant, fontWeight: 700, fontSize: "0.9rem", color: tokens.text }}>
              {c.category} <span style={{ color: tokens.dim, fontWeight: 400 }}>({num(c.n)})</span>
            </div>
            <button onClick={() => hideCategory(c, true)} disabled={working === c.category} style={dangerBtn}>
              {working === c.category ? "…" : "הסתרת הקטגוריה"}
            </button>
          </div>
        ))}
      </div>
    </section>
  );

  const hiddenCatsPart = shownHiddenCats.length > 0 && (
    <section style={{ marginTop: "1.6rem" }}>
      <h2 style={sectionH}>קטגוריות מוסתרות ({num(shownHiddenCats.length)})</h2>
      <div style={{ display: "grid", gap: "0.5rem" }}>
        {shownHiddenCats.map((c) => (
          <div key={c.category} style={{ ...rowBox, background: "rgba(0,0,0,0.02)" }}>
            <div style={{ flex: 1, minWidth: 150, fontFamily: tokens.assistant, fontWeight: 700, fontSize: "0.9rem", color: tokens.dim }}>
              {c.category} <span style={{ fontWeight: 400 }}>({countHe(c.n, "מוצר מוסתר אחד", "מוסתרים")})</span>
            </div>
            <button onClick={() => hideCategory(c, false)} disabled={working === c.category} style={{ ...miniBtn, color: "#1A7A4D", borderColor: "rgba(37,199,126,0.45)" }}>
              {working === c.category ? "…" : "החזרה לאתר"}
            </button>
          </div>
        ))}
      </div>
    </section>
  );

  const hiddenPart = (!query || shownHidden.length > 0) && (
    <section style={{ marginTop: "1.6rem" }}>
      <h2 style={sectionH}>מוצרים מוסתרים{known ? ` (${num(shownHidden.length)})` : ""}</h2>
      {busy ? (
        <p role="status" style={{ fontFamily: tokens.assistant, color: tokens.dim }}>טוען…</p>
      ) : known && hidden.length === 0 ? (
        <p style={{ fontFamily: tokens.assistant, color: tokens.dim }}>אין כרגע מוצרים מוסתרים.</p>
      ) : (
        <div style={{ display: "grid", gap: "0.5rem" }}>
          {shownHidden.map((p) => (
            <div key={p.id} style={{ ...rowBox, background: "rgba(0,0,0,0.02)" }}>
              <div style={{ flex: 1, minWidth: 170 }}>
                <div style={{ fontFamily: tokens.assistant, fontWeight: 700, fontSize: "0.9rem", color: tokens.dim }}>{p.name}</div>
                <div style={{ fontFamily: tokens.assistant, fontSize: "0.78rem", color: tokens.dim }}>
                  {p.category || "בלי קטגוריה"} · <span dir="ltr">{p.sku || "—"}</span>
                </div>
              </div>
              <button onClick={() => hideProduct(p, false)} disabled={working === p.id} style={{ ...miniBtn, color: "#1A7A4D", borderColor: "rgba(37,199,126,0.45)" }}>
                {working === p.id ? "…" : "החזרה לאתר"}
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );

  return (
    <>
      <SiteHeader />
      <main id="main-content" tabIndex={-1} onClickCapture={guard.onClickCapture} style={{ maxWidth: 1000, margin: "0 auto", padding: "clamp(1.25rem,4vw,2.5rem) clamp(1rem,4vw,2.5rem) 5rem" }}>
        <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.dim, marginBottom: "0.8rem" }}>
          <Link href="/admin/?tab=products" style={crumbLink}>ניהול</Link> · הסתרה מהאתר
        </div>
        <h1 style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "clamp(1.5rem,4vw,2.2rem)", color: tokens.text }}>
          הסתרה מהאתר
        </h1>
        <p style={{ fontFamily: tokens.assistant, color: tokens.body, marginTop: "0.4rem", maxWidth: 760 }}>
          מוצר או קטגוריה שהוסתרו כאן <strong>לא יחזרו לאתר גם אחרי עדכון מרווחית</strong>.
          שום דבר לא נמחק — אפשר להחזיר בלחיצה, והמוצר חוזר מיד.
        </p>
        <p style={{ fontFamily: tokens.assistant, color: tokens.body, marginTop: "0.4rem" }}>
          המוצר נגמר? <Link href="/admin/finished" style={{ ...crumbLink, padding: "0.8rem 0", margin: "-0.8rem 0", textDecoration: "underline" }}>עדיף להעביר אותו ל״ניגמרים״</Link>
        </p>

        {err && (
          <div style={{ marginTop: "0.8rem" }}>
            <p role="alert" style={{ fontFamily: tokens.assistant, color: "#C0143C", marginBottom: "0.5rem" }}>{err}</p>
            <button onClick={() => load(true)} style={miniBtn}>נסו שוב</button>
          </div>
        )}

        <input
          type="search"
          aria-label="חיפוש מוצר, קבוצה או קטגוריה"
          placeholder="🔍 שם מוצר, קוד או קטגוריה…"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          style={{ width: "100%", fontFamily: tokens.assistant, fontSize: "1rem", padding: "0.85rem 1rem", borderRadius: 14, border: `1px solid ${tokens.border}`, background: tokens.surface, color: tokens.text, marginTop: "1.2rem" }}
        />

        {query ? (
          <>
            {/* The answer, right under the field: what there is and how much of it. A category is a row or two, so it stands before the products. */}
            <p role={hit?.failed ? "alert" : "status"} style={{ fontFamily: tokens.assistant, fontSize: "0.92rem", color: hit?.failed ? "#C0143C" : tokens.body, marginTop: "0.7rem" }}>
              {!hit ? "מחפש…"
                : hit.failed ? <>החיפוש נכשל. בדקו את החיבור. <button onClick={() => setRound((n) => n + 1)} style={miniBtn}>נסו שוב</button></>
                : things ? `נמצאו: ${things}`
                : `לא נמצא כלום עבור ״${query}״.`}
            </p>
            {groupsPart}
            {catsPart}
            {hiddenCatsPart}
            {foundPart}
            {hiddenPart}
          </>
        ) : (
          <>
            {groupsPart}
            {catsPart}
            {hiddenCatsPart}
            {hiddenPart}
          </>
        )}
      </main>
      <Answer said={answer} say={setAnswer} />
      <SiteFooter />
    </>
  );
}

const sectionH: React.CSSProperties = {
  fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.05rem", color: tokens.text, marginBottom: "0.5rem",
};
const rowBox: React.CSSProperties = {
  display: "flex", alignItems: "center", gap: "0.7rem", flexWrap: "wrap",
  border: `1px solid ${tokens.border}`, borderRadius: 12, background: "#fff", padding: "0.7rem 0.9rem",
};
const miniBtn: React.CSSProperties = {
  fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.85rem", color: tokens.text,
  background: "#fff", border: `1px solid ${tokens.border}`, padding: "0.5rem 1rem",
  minHeight: 44, borderRadius: 999, cursor: "pointer",
};
const dangerBtn: React.CSSProperties = {
  ...miniBtn, color: "#C0143C", borderColor: "rgba(192,20,60,0.35)", background: "rgba(192,20,60,0.05)",
};
/** As big as a finger, in the same place as before. */
const crumbLink: React.CSSProperties = { color: tokens.accent, textDecoration: "none", display: "inline-block", padding: "0.8rem 0.6rem", margin: "-0.8rem -0.6rem" };
