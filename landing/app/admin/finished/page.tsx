"use client";

// Manager screen: products that ran out.
//
// The owner's father moves a finished product to "ניגמרים" in Rivhit, and it leaves the site with the next update. What he
// forgot stays on sale. Here it is found (by name, by code, with a scanner, or in the list of those whose stock in
// Rivhit is 0 or less) and moved with one button: in Rivhit first, and then off the site. The way back is the same.
// All of that is components/FinishedButton.tsx; this file is the search and the lists around it.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentProps, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import SiteHeader from "../../components/SiteHeader";
import SiteFooter from "../../components/SiteFooter";
import ProductImage from "../../components/ProductImage";
import AdminFrame, { crumbLink } from "../components/AdminFrame";
import { useBackCloses } from "../components/backCloses";
import FinishedButton from "../components/FinishedButton";
import { adopt, movedNo, onTheWay, stepOf, stepsNo, stopped, subscribe, within, type Step } from "../components/finishedMoves";
import Scanner from "../inventory/components/Scanner";
import { SCAN_MISSED, useQtyBurstGuard, useWedge } from "../inventory/components/WedgeInput";
import { useTapGuard } from "../quotes/components/tapGuard";
import { countHe, inNameOrCode, searchPatterns } from "../../../lib/adminLists";
import { useAuth } from "../../../lib/auth";
import { isFinished, mergeLists, parseLists, toItem, whenHe, type Item, type Lists } from "../../../lib/finished";
import { isMissingBackend } from "../../../lib/inventory";
import { sanitizeQuery } from "../../../lib/searchRank";
import { supabase } from "../../../lib/supabaseClient";
import { num, tokens } from "../../../lib/ui";

const TITLE = "מוצרים שנגמרו";
/** So many rows of a list at first. */
const FIRST = 20, RESULTS = 30;
/** So long he waits for a list or a search. Then he is told, and can ask again. */
const PATIENCE_MS = 20_000, NO_ANSWER = { data: null, count: null, error: { message: "", code: "" }, status: 0 };
const COLUMNS = "id,name,category,sku,barcode,stock_quantity,picture_link,rotation_override,is_active,group_id";

type FoundRow = { item: Item; finished: boolean; tag: string };
type Found = { query: string; rows: FoundRow[]; total: number; failed: boolean };

export default function FinishedAdminPage() {
  const router = useRouter();
  const { session, isManager, loading, confirmed } = useAuth();
  useEffect(() => {
    if (loading) return;
    if (!session) router.replace("/login");
    // Whoever may not be here is sent away by the server's answer, not by the memory of his last visit.
    else if (!isManager && confirmed) router.replace("/catalog");
  }, [loading, session, isManager, confirmed, router]);

  if (loading || !isManager) return <AdminFrame title={TITLE} crumb={TITLE} width={1000} />;
  return <Screen />;
}

function Screen() {
  /** The server's last answer. */
  const [lists, setLists] = useState<Lists | null>(null);
  const [state, setState] = useState<"wait" | "ok" | "failed" | "missing">("wait");
  const [input, setInput] = useState("");
  /** What is looked for. `no`: also when the same code is scanned again. */
  const [wanted, setWanted] = useState({ query: "", no: 0 });
  const [found, setFound] = useState<Found | null>(null);
  const [camera, setCamera] = useState(false);
  const [note, setNote] = useState("");
  const field = useRef<HTMLInputElement | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const loadNo = useRef(0);
  const load = useCallback(async () => {
    const no = ++loadNo.current, askedAt = performance.now();
    const { data, error, status } = await within(PATIENCE_MS, supabase.rpc("finished_products"), NO_ANSWER);
    if (!alive.current || no !== loadNo.current) return;
    const fresh = error ? null : parseLists(data);
    if (!fresh) {
      // "Nothing ran out" is never said when the truth is "we could not ask". Lists that are here already stay.
      const missing = !!error && isMissingBackend({ message: error.message, code: error.code, status });
      setState((s) => (s === "ok" ? s : missing ? "missing" : "failed"));
      return;
    }
    adopt(fresh.open, askedAt);
    setLists(fresh);
    setState("ok");
  }, []);

  // ---- the search
  const look = useCallback((typed: string) => {
    const words = sanitizeQuery(typed);
    setWanted((w) => ({ query: words.length < 2 ? "" : words, no: w.no + 1 })); // one letter is no question yet
  }, []);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const type = (typed: string) => {
    setInput(typed);
    setNote("");
    clearTimeout(timer.current);
    timer.current = setTimeout(look, 350, typed);
  };
  /** At once: Enter, a scan, "✕". */
  const go = (typed: string) => { clearTimeout(timer.current); setInput(typed); setNote(""); setCamera(false); look(typed); };
  const missed = () => { setCamera(false); setNote(SCAN_MISSED); };
  // A scanner types into whatever has the cursor. In this field its code takes the place of what stood there, and
  // without any field (he has just pressed a button) it comes here as well.
  const onKeyDown = useQtyBurstGuard({
    getValue: () => field.current?.value ?? input, setValue: setInput, onBurst: go, onMissed: missed,
    onEnter: () => {
      const f = field.current, typed = f?.value ?? input;
      go(typed);
      // A name typed on a phone: the keyboard goes, there are the results. Otherwise the next scan (from a slow scanner) or word replaces this one.
      if (/^\d{6,}$/.test(typed.trim()) || !window.matchMedia("(pointer: coarse)").matches) f?.select(); else f?.blur();
    },
  });
  // He may be far down in the lists: what came of the scan stands at the top.
  const up = () => window.scrollTo(0, 0);
  useWedge((code) => { go(code); up(); }, () => { missed(); up(); });

  const { query, no } = wanted;
  useEffect(() => {
    if (!query) return;
    let live = true;
    void (async () => {
      let q = supabase.from("products").select(COLUMNS, { count: "exact" });
      // UPC-A with the zero of EAN-13 in front of it is the same code: without the zero both are found.
      for (const word of searchPatterns(query.replace(/^0(?=\d{12}$)/, ""))) q = q.or(inNameOrCode(word));
      const { data, count, error } = await within(PATIENCE_MS, q.order("is_active", { ascending: false }).order("name").order("id").limit(RESULTS), NO_ANSWER);
      if (!live || !alive.current) return;
      const list = Array.isArray(data) ? (data as Record<string, unknown>[]) : null;
      const rows = (list ?? []).flatMap((r): FoundRow[] => {
        const item = toItem(r);
        if (!item) return [];
        const finished = isFinished(r);
        return [{ item, finished, tag: finished ? "כבר ב״ניגמרים״" : r.is_active === false ? "לא מוצג באתר" : "" }];
      });
      setFound({ query, rows, total: count ?? rows.length, failed: !!error || !list });
    })();
    return () => { live = false; };
  }, [query, no]);
  // Results belong to the words that stand in the field now: a list of before never flashes while the next one is on its way.
  const hit = query && found?.query === query ? found : null;

  // ---- what is on the screen: rows stay where they are while he works in them
  const [view, setView] = useState<Lists | null>(null);
  const [of, setOf] = useState<{ lists: Lists | null; query: string }>({ lists: null, query: "" });
  if (of.lists !== lists || of.query !== query) {
    setOf({ lists, query });
    if (lists && !query) setView((v) => mergeLists(of.query ? null : v, lists, (id) => !!stepOf(id)));
  }
  // The lists are asked for at once, and again when the last one is through: "הועברו לאחרונה" has it now, with who and when.
  // And when one has stopped that he found by the search, and that stands in none of them: the server has it on top.
  useSyncExternalStore(subscribe, stepsNo, stepsNo);
  const moved = movedNo(), working = onTheWay();
  const nowhere = !query && !!view && stopped().some((id) => ![view.open, view.likely, view.moved].some((rows) => rows.some((r) => r.id === id)));
  const known = useRef({ moved: -1, nowhere: false });
  useEffect(() => {
    const before = known.current;
    if (working && before.moved >= 0) return;
    known.current = { moved, nowhere };
    if (before.moved !== moved || (nowhere && !before.nowhere)) void load();
  }, [working, moved, nowhere, load]);
  // A line in front of him went away or is somewhere else now: the button under his finger may be another one. Measured,
  // and not guessed from what changed: when it is only further down, his next tap counts.
  const guard = useTapGuard(null);
  const page = useRef<HTMLElement | null>(null);
  // The question of a product lies over the page and does not move with the lines: a tap on it counts.
  const onClickCapture = (e: React.MouseEvent) => { if (page.current?.contains(e.target as Node)) guard.onClickCapture(e); };
  const was = useRef(new Map<Element, { top: number; bottom: number }>());
  useLayoutEffect(() => {
    const { scrollY, innerHeight } = window;
    const now = new Map([...page.current!.querySelectorAll("[data-product]")].map((e) => {
      const b = e.getBoundingClientRect();
      return [e, { top: Math.round(b.top + scrollY), bottom: Math.round(b.bottom + scrollY) }] as const;
    }));
    if ([...was.current].some(([e, r]) => r.bottom > scrollY && r.top < scrollY + innerHeight && now.get(e)?.top !== r.top)) guard.moved();
    was.current = now;
  });

  const unfinished = numberOf(view?.open ?? [], (s) => !!s && s.at !== "done"); // without a step: he has closed it
  return (
    <>
      <SiteHeader />
      <main ref={page} id="main-content" tabIndex={-1} onClickCapture={onClickCapture} style={{ maxWidth: 1000, margin: "0 auto", padding: "clamp(1.25rem,4vw,2.5rem) clamp(1rem,4vw,2.5rem) 5rem" }}>
        <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.dim, marginBottom: "0.8rem" }}>
          <Link href="/admin/?tab=products" style={crumbLink}>ניהול</Link> · {TITLE}
        </div>
        <h1 style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "clamp(1.5rem,4vw,2.2rem)", color: tokens.text }}>{TITLE}</h1>
        <p style={{ ...body, marginTop: "0.4rem", maxWidth: 760 }}>
          מוצר נגמר ועדיין מופיע באתר? לוחצים ״נגמר״: הוא עובר ל״ניגמרים״ ברווחית ויורד מהאתר מיד.
          שום דבר לא נמחק, ואפשר להחזיר בלחיצה.
        </p>

        <div style={{ display: "flex", gap: "0.5rem", marginTop: "1.2rem" }}>
          <input ref={field} type="search" aria-label="חיפוש מוצר לפי שם, קוד או ברקוד" placeholder="🔍 שם, קוד או ברקוד" value={input}
            onChange={(e) => type(e.target.value)} onKeyDown={onKeyDown} autoComplete="off" autoCorrect="off" spellCheck={false} enterKeyHint="search" maxLength={80}
            data-autoupdate="ignore" style={{ flex: 1, minWidth: 0, fontFamily: tokens.assistant, fontSize: "1rem", padding: "0.85rem 1rem", borderRadius: 14, border: `1px solid ${tokens.border}`, background: tokens.surface, color: tokens.text }} />
          <button type="button" onClick={() => { setNote(""); setCamera(true); }} aria-label="סריקת ברקוד במצלמה" style={{ ...plainBtn, borderRadius: 14, paddingInline: "0.9rem" }}>📷 סריקה</button>
        </div>
        {note && <p role="alert" style={{ ...body, color: RED, marginTop: "0.6rem" }}>{note}</p>}

        {query ? (
          <section aria-label="תוצאות החיפוש" style={{ marginTop: "0.7rem" }}>
            <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: "0.3rem 0.8rem", marginBottom: "0.6rem", minHeight: 44 }}>
              <p role={hit?.failed ? "alert" : "status"} style={{ ...body, flex: "1 1 140px", color: hit?.failed ? RED : tokens.body }}>
                {!hit ? "מחפש…"
                  : hit.failed ? "החיפוש נכשל. בדקו את החיבור."
                  : !hit.total ? `לא נמצא מוצר עבור ״${query}״.`
                  : hit.total > hit.rows.length ? `נמצאו ${num(hit.total)} מוצרים. מוצגים ${num(hit.rows.length)} הראשונים, קודם אלה שבאתר. כדי למצוא אחר מוסיפים עוד מילה.`
                  : hit.total === 1 ? "נמצא מוצר אחד." : `נמצאו ${num(hit.total)} מוצרים.`}
              </p>
              {hit?.failed && <button type="button" onClick={() => look(input)} style={plainBtn}>נסו שוב</button>}
              <button type="button" onClick={() => go("")} style={plainBtn}>סגירת החיפוש</button>
            </div>
            <div style={rows}>
              {hit?.rows.map((r) => <Line key={r.item.id} item={r.item} meta={stockHe(r.item, r.finished ? "" : undefined)} finished={r.finished} tag={r.tag} />)}
            </div>
          </section>
        ) : state === "wait" ? (
          <p role="status" style={{ ...body, color: tokens.dim, marginTop: "1.4rem" }}>טוען…</p>
        ) : state !== "ok" || !view ? (
          <div style={{ marginTop: "1.4rem" }}>
            <p role="alert" style={{ ...body, color: RED, marginBottom: "0.5rem" }}>
              {state === "missing" ? "הרשימות של המסך הזה עוד לא הופעלו בשרת. החיפוש עובד." : "טעינת הרשימות נכשלה. בדקו את החיבור ונסו שוב."}
            </p>
            <button type="button" onClick={() => { setState("wait"); void load(); }} style={plainBtn}>נסו שוב</button>
          </div>
        ) : (
          <>
            {/* First of the lists, and under the search: it arrives later, and would push the field away under his finger and what he has just scanned off the screen. */}
            {!!view.open.length && (
              <Part title="העברות שלא הסתיימו" count={unfinished} note={unfinished ? "התחילו ונעצרו באמצע. אפשר להמשיך אותן, או לבטל." : "הכול הסתיים."}>
                {view.open.map((p) => <Line key={p.id} item={p} meta={stockHe(p)} finished={p.back} />)}
              </Part>
            )}
            <Part title="כנראה נגמרו" count={numberOf(view.likely, (s) => s?.at !== "done" || s.back)} note="לפי המלאי שרשום ברווחית: 0 או פחות. כדאי להציץ במדף לפני שמעבירים." none="אין עכשיו באתר מוצרים עם מלאי 0 או פחות ברווחית.">
              {view.likely.map((p) => <Line key={p.id} item={p} meta={stockHe(p)} />)}
            </Part>
            <Part title="הועברו לאחרונה" count={numberOf(view.moved, (s) => s?.at !== "done" || !s.back)} note="המוצרים האחרונים שעברו ל״ניגמרים״, מכאן או ברווחית. ״להחזיר״ מחזיר לקטגוריה הקודמת ולאתר. מה שעבר לפני כן מוצאים בחיפוש." none="ב־30 הימים האחרונים לא עבר שום מוצר ל״ניגמרים״.">
              {view.moved.map((p) => (
                <Line key={p.id} item={p} finished category={p.from_category || null}
                  meta={[whenHe(p.moved_at), p.from_category && `מ״${p.from_category}״`, p.by ? `על ידי ${p.by}` : "ברווחית"].filter(Boolean).join(" · ")} />
              ))}
            </Part>
          </>
        )}
      </main>
      {camera && <Camera onDetected={go} onClose={(e) => { setCamera(false); if (e) setNote(e); }} />}
      <SiteFooter />
    </>
  );
}

/** The camera of the stock count. It lies over the whole screen, so "back" closes it. */
function Camera(props: ComponentProps<typeof Scanner>) {
  useBackCloses(() => props.onClose());
  return <Scanner {...props} />;
}

/** "כדורים · מלאי ברווחית: -3". */
const stockHe = (p: Item, where = p.category || "בלי קטגוריה"): string =>
  [where, p.stock_quantity === null ? "" : `מלאי ברווחית: ${num(p.stock_quantity)}`].filter(Boolean).join(" · ");

/** The number of a list. A row that he has just dealt with still stands there, and is not one of them any more. */
const numberOf = (rows: readonly Item[], one: (s?: Step) => boolean): number => rows.filter((r) => one(stepOf(r.id))).length;

function Part({ title, count, note, none, children }: { title: string; count: number; note: string; none?: string; children: ReactNode[] }) {
  const [all, setAll] = useState(false);
  return (
    <section aria-label={title} style={{ marginTop: "1.6rem" }}>
      <h2 style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.05rem", color: tokens.text, marginBottom: "0.2rem" }}>{title}{count > 0 ? ` (${num(count)})` : ""}</h2>
      <p style={{ ...body, fontSize: "0.85rem", color: tokens.dim, marginBottom: "0.6rem" }}>{children.length ? note : none}</p>
      <div style={rows}>{all ? children : children.slice(0, FIRST)}</div>
      {!all && children.length > FIRST && <button type="button" onClick={() => setAll(true)} style={{ ...plainBtn, marginTop: "0.6rem" }}>עוד {countHe(children.length - FIRST, "מוצר אחד", "מוצרים")}</button>}
    </section>
  );
}

/** One product. On a phone its button has a line of its own, wide enough for what will stand there afterwards: so the line stays as tall as it is. */
function Line({ item, meta, tag, finished, category }: { item: Item; meta: string; tag?: string; finished?: boolean; category?: string | null }) {
  const { id, name, sku, barcode, picture_link, rotation_override } = item;
  const now = stepOf(id)?.at === "done" ? "" : tag; // where it is by now, its button says
  return (
    <div data-product={id} style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: "0.35rem 0.8rem", border: `1px solid ${tokens.border}`, borderRadius: 12, background: "#fff", padding: "0.6rem 0.8rem" }}>
      <div style={{ flex: "1 1 250px", minWidth: 0, display: "flex", alignItems: "center", gap: "0.7rem" }}>
        <span style={{ width: 56, height: 56, flex: "0 0 auto", borderRadius: 10, overflow: "hidden", background: "#fff", display: "block" }}>
          <ProductImage pictureLink={picture_link} name={name} rotation={rotation_override} placeholderStyle={{ fontSize: "0.9rem" }} />
        </span>
        <span style={{ minWidth: 0 }}>
          <span style={{ display: "block", fontFamily: tokens.assistant, fontWeight: 700, fontSize: "0.95rem", lineHeight: 1.3, color: tokens.text, overflowWrap: "anywhere", textWrap: "pretty" }}>{name}</span>
          <span style={{ display: "block", fontFamily: tokens.assistant, fontSize: "0.82rem", lineHeight: 1.45, color: tokens.body, overflowWrap: "anywhere" }}>{meta}</span>
          <span style={{ display: "block", fontFamily: tokens.assistant, fontSize: "0.78rem", color: tokens.dim }}>
            קוד <bdi dir="ltr">{sku || barcode || "אין"}</bdi>{now && <strong style={{ color: AMBER, fontWeight: 700 }}> · {now}</strong>}
          </span>
        </span>
      </div>
      <div style={{ flex: "1 1 250px", minWidth: 0, display: "flex", justifyContent: "flex-end" }}>
        <FinishedButton product={{ id, name }} finished={finished} category={category} />
      </div>
    </div>
  );
}

const RED = "#C0143C", AMBER = "#B45309";
const body: React.CSSProperties = { fontFamily: tokens.assistant, color: tokens.body, margin: 0, lineHeight: 1.55, textWrap: "pretty" };
const rows: React.CSSProperties = { display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: "0.5rem" };
const plainBtn: React.CSSProperties = {
  fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.85rem", color: tokens.text, background: "#fff", border: `1px solid ${tokens.border}`,
  padding: "0.5rem 1rem", minHeight: 44, borderRadius: 999, cursor: "pointer", whiteSpace: "nowrap",
};
