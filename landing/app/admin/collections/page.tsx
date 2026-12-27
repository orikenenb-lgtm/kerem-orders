"use client";

// Manager screen: customer-specific catalog links ("קישור לרשת").
// Create a named collection, tick whether it shows prices, add/remove
// products (start with 50, grow over time), copy the shareable link.
//
// Data lives in collections / collection_products (manager-only RLS);
// the public page reads through the catalog_collection RPC.

import { useCallback, useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import SiteHeader from "../../components/SiteHeader";
import SiteFooter from "../../components/SiteFooter";
import AdminFrame from "../components/AdminFrame";
import Answer, { intoView, type Said } from "../components/Answer";
import { FreshList } from "../components/freshList";
import { useTapGuard } from "../quotes/components/tapGuard";
import ProductImage from "../../components/ProductImage";
import AdminProductBrowser, { fetchAllMatchingIds, type BrowserProduct, type BrowserFilter } from "../components/AdminProductBrowser";
import { countHe, tooLow } from "../../../lib/adminLists";
import { supabase } from "../../../lib/supabaseClient";
import { useAuth } from "../../../lib/auth";
import { ils, num, tokens } from "../../../lib/ui";
import { mirrorSrc } from "../../../lib/imageMirror";
import { rivhitImg } from "../../../lib/images";
import { featureFlags } from "../../../lib/featureFlags";
import { toLogin } from "../../../lib/wanted";

// "Everything at once": add all the products the browser is showing in one
// click, and fill every price in the pricing screen from one rule. Both are
// the owner's ask — building a 856-product catalogue one click at a time, and
// then pricing it one field at a time, is the workflow this replaces.
const ffBulk = featureFlags.ff_collection_bulk;
const ffFast = featureFlags.ff_staff_fast;

// Rows per write. PostgREST accepts far more, but a chunk this size keeps each
// request small enough to fail cleanly and be reported by name, and 856
// products is nine requests, not one for each.
const WRITE_CHUNK = 100;
// Ids per read filter. An `in.(…)` list travels in the URL; 150 uuids is
// ~6KB, comfortably under every proxy's URL limit, where 856 would not be.
const READ_CHUNK = 150;

function chunks<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

// One rule, applied to every product's REGULAR price (the manager's global
// price when one exists, else the Rivhit list price — the same base the
// pricing screen prints as "מחיר רגיל"). The result lands in the drafts, not
// the database: the manager still sees every number, can fix any of them by
// hand, and saves once. The collection-wide discount is deliberately not part
// of the base — a custom price is final and that discount never applies to it,
// so basing the rule on an already-discounted number would double-discount.
type RuleMode = "discount" | "markup" | "fixed";
function priceByRule(mode: RuleMode, value: number, regular: number): number | null {
  if (!Number.isFinite(value)) return null;
  let p: number;
  if (mode === "fixed") p = value;
  else if (mode === "discount") { if (value <= 0 || value >= 100) return null; p = regular * (100 - value) / 100; }
  else { if (value <= 0 || value > 1000) return null; p = regular * (100 + value) / 100; }
  p = Math.round(p * 100) / 100;
  if (p <= 0 || p > 999999) return null;
  return p;
}

type Collection = {
  id: string;
  slug: string;
  name: string;
  show_prices: boolean;
  discount_percent: number | string | null;
  is_active: boolean;
  created_at: string;
  n?: number;
};

// The browser hands back full product rows; the collection only stores ids,
// but keeping the same shape means members and search results render alike.
type ProductRow = BrowserProduct;

// A member additionally knows its two price layers: the exact price set for
// THIS collection (col_price, from collection_products.price_override) and the
// manager's global price for everyone (glob_price, from price_overrides).
// Both are needed to tell the manager the truth: what the customer in this
// link will actually see, and what he would have seen without the override.
type MemberRow = ProductRow & { col_price: number | null; glob_price: number | null; barcode: string | null;
  /** Rivhit group number — orders the categories the way Rivhit does. */
  group_id?: number | null;
  /** When it was added to THIS catalogue (collection_products.added_at).
   *  The pricing screen shows the newest first, so what the manager just
   *  added is at the top when he goes to price it. */
  added_at?: string | null;
  /** Whether the customer can actually see this member. A product hidden or
   *  discontinued after it was added stays in collection_products, but
   *  catalog_collection filters it out of the link the customer opens. */
  is_active?: boolean | null };

// Unguessable link token: 12 chars, URL-safe, from the browser CSPRNG.
function makeSlug(): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

// Parse a typed price exactly as typed (D-014: never strip before parsing).
// "" is the deliberate way back to the regular price; 0 is refused so a typo
// cannot clear an override by accident.
function parsePriceInput(raw: string): { ok: true; value: number | null } | { ok: false; error: string } {
  const t = raw.trim().replace("٫", ".").replace(",", ".");
  if (t === "") return { ok: true, value: null };
  const n = Math.round(Number(t) * 100) / 100; // agorot, like every price in the system
  if (!Number.isFinite(n)) return { ok: false, error: "מחיר לא תקין — מספר בלבד, למשל 12.90" };
  if (n <= 0) return { ok: false, error: "מחיר מותאם חייב להיות גדול מאפס. כדי לחזור למחיר הרגיל — משאירים ריק ושומרים." };
  if (n > 999999) return { ok: false, error: "המחיר גבוה מדי." };
  return { ok: true, value: n };
}

/** The prices the manager set for everybody. Few, so all of them are read while the members are on their way.
 *  null = they could not be read: without them the list would show another price than the customer sees. */
async function globalPrices(): Promise<Map<string, number> | null> {
  const STEP = 1000;
  const out = new Map<string, number>();
  for (let from = 0; ; from += STEP) {
    const { data, error } = await supabase.from("price_overrides").select("product_id, price").is("user_id", null).order("product_id").range(from, from + STEP - 1);
    if (error) return null;
    const rows = (data ?? []) as { product_id: string; price: number | string }[];
    for (const o of rows) out.set(o.product_id, Number(o.price));
    if (rows.length < STEP) return out;
  }
}

const countSaved = (n: number) => (n === 1 ? "מחיר אחד נשמר" : `${num(n)} מחירים נשמרו`);

const base = process.env.NEXT_PUBLIC_BASE_PATH || "";

function collectionUrl(slug: string): string {
  if (typeof window === "undefined") return `${base}/collection/?k=${slug}`;
  return `${window.location.origin}${base}/collection/?k=${slug}`;
}

export default function CollectionsAdminPage() {
  const router = useRouter();
  const { session, isManager, loading, confirmed } = useAuth();

  const [collections, setCollections] = useState<Collection[]>([]);
  const [busy, setBusy] = useState(true);
  /** The lists could not be read: never to be told as "there are none". */
  const [listErr, setListErr] = useState(false);
  // What came of the last thing he did. One answer, so that a green one from before never stands beside a red one.
  const [answer, setAnswer] = useState<Said | null>(null);
  const setErr = (text: string) => setAnswer(text ? { text, bad: true } : null);
  const setNotice = (text: string) => setAnswer(text ? { text, bad: false } : null);

  // create form
  const [newName, setNewName] = useState("");
  const [newPrices, setNewPrices] = useState(false);
  const [creating, setCreating] = useState(false);

  // editing state: which collection is open + its member ids
  const [openId, setOpenId] = useState<string | null>(null);
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [membersBusy, setMembersBusy] = useState(false);
  const [membersErr, setMembersErr] = useState(false);
  /** Nobody knows yet what is in the open list. */
  const unknown = members.length === 0 && (membersBusy || membersErr);
  const [listOpen, setListOpen] = useState(false);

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

  // The skeleton is for the FIRST load only. Every add and every remove calls
  // this to refresh the member counts, and flipping `busy` back on swapped the
  // whole list for "טוען…" — which unmounted <AdminProductBrowser> and threw
  // away its search text, its category chip and its scroll position. Building a
  // 50-item catalogue meant paying that reset 50 times. Refreshes now update
  // the counts underneath a list that never disappears.
  const loadedOnceRef = useRef(false);
  const listNo = useRef(0);
  const loadCollections = useCallback(async () => {
    if (!isManager) return;
    if (!loadedOnceRef.current) setBusy(true);
    const no = ++listNo.current;
    const { data, error } = await supabase
      .from("collections")
      .select("id,slug,name,show_prices,discount_percent,is_active,created_at, collection_products(count)")
      .order("created_at", { ascending: false });
    if (!mountedRef.current || no !== listNo.current) return; // it was asked for again meanwhile
    setListErr(!!error);
    if (error) { setBusy(false); return; }
    type RawRow = Collection & { collection_products?: { count: number }[] };
    setCollections(((data ?? []) as RawRow[]).map((r) => ({
      ...r,
      n: r.collection_products?.[0]?.count ?? 0,
    })));
    loadedOnceRef.current = true;
    setBusy(false);
  }, [isManager]);

  useEffect(() => { loadCollections(); }, [loadCollections]);

  const createCollection = async () => {
    const name = newName.trim();
    if (!name || creating) return;
    setCreating(true);
    setErr("");
    const { error } = await supabase
      .from("collections")
      .insert({ name, slug: makeSlug(), show_prices: newPrices });
    if (!mountedRef.current) return;
    setCreating(false);
    if (error) { setErr("יצירת הקטלוג נכשלה. נסו שוב."); return; }
    setNewName("");
    setNewPrices(false);
    setNotice(`הקטלוג ״${name}״ נוצר — עכשיו מוסיפים אליו מוצרים.`);
    loadCollections();
  };

  const toggleActive = async (c: Collection) => {
    const { error } = await supabase
      .from("collections")
      .update({ is_active: !c.is_active })
      .eq("id", c.id);
    if (error) { setErr("העדכון נכשל. בדקו את החיבור ונסו שוב."); return; }
    loadCollections();
  };

  // One click sets a percentage off EVERY product in this catalogue. It is
  // stored on the collection and applied server-side inside catalog_collection,
  // so it covers products added later too — no need to re-apply, and no
  // per-product rows to keep in sync.
  // The typed value used to be clamped: "-15" lost its minus and became 15%,
  // and "150" became 99.99% — a near-free price list from one slip of the
  // keyboard, reported back as a success ("הנחה של 99.99% הוחלה"). Out-of-range
  // input is refused now, and a very large discount has to be confirmed, so a
  // typo cannot quietly become the price a chain buyer sees.
  const setDiscount = async (c: Collection, pct: number) => {
    if (!Number.isFinite(pct) || pct < 0 || pct > 99.99) {
      setErr("אחוז ההנחה חייב להיות בין 0 ל־99.99.");
      return;
    }
    const d = Math.round(pct * 100) / 100;
    if (d > 50 && !confirm(`הנחה של ${d}% על הקטלוג ״${c.name}״ — זו הנחה גדולה מאוד. להמשיך?`)) return;
    setErr("");
    const { error } = await supabase.from("collections").update({ discount_percent: d }).eq("id", c.id);
    if (error) { setErr("שמירת ההנחה נכשלה. בדקו את החיבור ונסו שוב."); return; }
    setNotice(d > 0
      ? `הנחה של ${d}% הוחלה על הקטלוג ״${c.name}״. מוצר שיש לו מחיר מותאם נשאר במחיר שלו.`
      : `ההנחה בקטלוג ״${c.name}״ בוטלה.`);
    loadCollections();
  };

  const togglePrices = async (c: Collection) => {
    const { error } = await supabase
      .from("collections")
      .update({ show_prices: !c.show_prices })
      .eq("id", c.id);
    if (error) { setErr("העדכון נכשל. בדקו את החיבור ונסו שוב."); return; }
    loadCollections();
  };

  /** The list whose link was copied a moment ago. */
  const [copied, setCopied] = useState<string | null>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(copiedTimer.current), []);
  const copyLink = async (c: Collection) => {
    try {
      await navigator.clipboard.writeText(collectionUrl(c.slug));
    } catch {
      // He copies it by hand, so it stays there until he closes it.
      setAnswer({ text: `הקישור: ${collectionUrl(c.slug)}`, bad: false, stay: true });
      return;
    }
    setCopied(c.id);
    clearTimeout(copiedTimer.current);
    copiedTimer.current = setTimeout(() => setCopied(null), 2_000);
    // What the customer would see is said before the link goes out to him.
    if (!c.is_active) setErr(`הקישור של ״${c.name}״ הועתק, אבל הוא כבוי: הלקוח לא יראה כלום עד שלוחצים ״הפעלת הקישור״.`);
    else if (!c.n) setErr(`הקישור של ״${c.name}״ הועתק, אבל אין עדיין מוצרים בקטלוג.`);
    else setNotice(`הקישור של ״${c.name}״ הועתק — אפשר לשלוח ללקוח.`);
  };

  // The list stays on the screen while it is read again after every small
  // change, so an answer that is older than a change must not undo it. Another
  // collection is another list: a late answer about the one before is dropped.
  const memberList = useRef(new FreshList<MemberRow>());
  /** Which one is open at this very moment. An answer about another one changes nothing on the screen: on a slow line
   *  the products of the one before were shown in this one, and "save" put them and their prices into it. */
  const openRef = useRef<string | null>(null);
  /** The server confirmed this change in that collection: show it now. */
  const confirmMembers = (of: string, change: (rows: MemberRow[]) => MemberRow[]) => {
    if (openRef.current !== of) return;
    memberList.current.confirm(change);
    setMembers(change);
  };

  const loadMembers = useCallback(async (collectionId: string) => {
    if (openRef.current !== collectionId) return;
    const list = memberList.current;
    const no = list.begin();
    setMembersBusy(true);
    // The last reading decides. An older one that comes late does not know the price and the barcode of what was added since.
    const settled = (failed: boolean) => { if (list.isLast(no)) { setMembersBusy(false); setMembersErr(failed); } };
    const prices = ffFast ? globalPrices() : null;
    type Joined = { sort_order: number; price_override: number | string | null; added_at?: string | null; products: (ProductRow & { barcode?: string | null; is_active?: boolean | null; group_id?: number | null }) | null };
    // Pages of 1,000 — PostgREST's row cap. A catalogue used to be 50 products
    // and one request; "add everything" makes 856 (and growing) ordinary, and
    // a silently truncated member list would hide products from the manager
    // that the customer's link still shows.
    const STEP = 1000;
    const raw: Joined[] = [];
    for (let from = 0; ; from += STEP) {
      const { data, error } = await supabase
        .from("collection_products")
        // Select every column BrowserProduct declares — the rows are typed as
        // that shape, so a short select would leave price/category undefined at
        // runtime while the types claim otherwise.
        // is_active comes along so the screen can say which members the customer
        // cannot actually see. A product hidden after it was added stays in
        // collection_products, but catalog_collection filters it out of the
        // customer's link — so without this the manager's list and the Excel he
        // hands a chain would disagree with the page he sent them.
        .select("sort_order, price_override, added_at, products(id,name,sku,price,category,picture_link,rotation_override,barcode,is_active,group_id)")
        .eq("collection_id", collectionId)
        .order("sort_order", { ascending: true })
        .order("product_id", { ascending: true })
        .range(from, from + STEP - 1);
      if (!mountedRef.current || list !== memberList.current) return;
      if (error) return settled(true);
      const page = (data ?? []) as unknown as Joined[];
      raw.push(...page);
      if (page.length < STEP) break;
    }
    const rows = raw.filter((r): r is Joined & { products: ProductRow } => !!r.products);

    // The manager's GLOBAL per-product prices (price_overrides, user_id null).
    // Without them the "regular price" shown next to the custom-price editor
    // would be the raw Rivhit price — a number the customer never sees when a
    // global override exists, which makes the comparison a lie exactly where
    // the manager is deciding a price. Members only, in URL-sized chunks.
    const ids = rows.map((r) => r.products.id);
    const globs = prices ? await prices : new Map<string, number>();
    if (!globs) {
      if (mountedRef.current && list === memberList.current) settled(true);
      return;
    }
    if (!prices) for (const part of chunks(ids, READ_CHUNK)) {
      const { data: po } = await supabase
        .from("price_overrides")
        .select("product_id, price")
        .is("user_id", null)
        .in("product_id", part);
      for (const o of (po ?? []) as { product_id: string; price: number | string }[]) {
        globs.set(o.product_id, Number(o.price));
      }
    }
    if (!mountedRef.current || list !== memberList.current) return;
    settled(false);
    const shown = list.take(no, rows.map((r) => ({
      ...r.products,
      barcode: r.products.barcode ?? null,
      col_price: r.price_override == null ? null : Number(r.price_override),
      glob_price: globs.get(r.products.id) ?? null,
      added_at: r.added_at ?? null,
    })));
    if (shown) setMembers(shown);
  }, []);

  // ---- the pricing screen: one pass over ALL the products, after picking ----
  // The owner's flow is "first I choose everything, then I price". The inline
  // ₪ button stays for one-off changes; this mode replaces the product browser
  // with a quiet list of only the collection's products, every price editable
  // at once, one save for all of it.
  const [pricingMode, setPricingMode] = useState(false);
  // Excel export: null = idle, otherwise "12/50" style progress for the button.
  const [exporting, setExporting] = useState<string | null>(null);

  // The floating top-left export button renders only where the layout has a
  // free gutter for it (content is maxWidth:1100 centered, so from ~1240px
  // there is empty margin on the left). Narrower than that it would cover the
  // sticky search bar's edge — the exact class of bug fixed in D-018/D-019 —
  // so phones and tablets keep the copy in the bottom bar instead.
  const [wideScreen, setWideScreen] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1240px)");
    const apply = () => setWideScreen(mq.matches);
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);
  const [priceDrafts, setPriceDrafts] = useState<Record<string, string>>({});
  const [batchBusy, setBatchBusy] = useState(false);
  /** The field that stopped the last save. */
  const [badPrice, setBadPrice] = useState<string | null>(null);

  const draftFor = (m: MemberRow): string =>
    priceDrafts[m.id] !== undefined ? priceDrafts[m.id] : (m.col_price != null ? String(m.col_price) : "");

  // A row is "changed" when its parsed draft differs from what is saved —
  // an untouched empty field is NOT a clear, so scrolling past products the
  // manager never priced can never erase anything.
  const draftChanged = (m: MemberRow): boolean => {
    if (priceDrafts[m.id] === undefined) return false;
    const parsed = parsePriceInput(priceDrafts[m.id]);
    if (!parsed.ok) return true; // invalid input counts as a change so save surfaces the error
    return parsed.value !== m.col_price;
  };
  const changedCount = pricingMode ? members.filter(draftChanged).length : 0;

  /** Both screens of the editor begin under the header. Without this he stayed as far down as he was in the other one,
   *  which is a hundred times longer: at the bottom of the site, without one price in sight. */
  const toEditor = () => requestAnimationFrame(() => document.getElementById(`col-editor-${openId}`)?.scrollIntoView({ block: "start" }));

  // The pricing screen is a step of its own for the back button of the phone, which leaves it like "חזרה" and asks the
  // same question. It is one step however often he goes in and out: closed by a button, it stays behind him in the
  // history, and "back" passes over it.
  const onStep = useRef(false);
  const step = () => { window.history.pushState({ ktPricing: true }, ""); onStep.current = true; };
  useEffect(() => { onStep.current = !!window.history.state?.ktPricing; }, []);

  const openPricing = () => {
    setPriceEditId(null);
    setPriceDrafts({});
    setPricingMode(true);
    setErr("");
    if (!onStep.current) step();
    toEditor();
  };

  const mayLeave = (): boolean => changedCount === 0 || window.confirm(batchBusy
    ? "השמירה עוד לא הסתיימה — לצאת בכל זאת?"
    : `יש ${countHe(changedCount, "שינוי מחיר אחד שלא נשמר", "שינויי מחיר שלא נשמרו")} — לצאת בלי לשמור?`);

  const closePricing = (): boolean => {
    if (!mayLeave()) return false;
    setPricingMode(false);
    setPriceDrafts({});
    toEditor();
    return true;
  };

  const onBack = useEffectEvent(() => {
    const was = onStep.current;
    onStep.current = !!window.history.state?.ktPricing;
    if (!was || onStep.current || !window.location.pathname.includes("/admin/collections")) return;
    if (!pricingMode) { window.history.back(); return; }
    const y = window.scrollY;
    if (closePricing()) return;
    step();
    // He stays, so his place stays too: the browser now goes to where the page stood before the prices were opened.
    requestAnimationFrame(() => window.scrollTo({ top: y, behavior: "instant" }));
  });
  // Listening once and for all: Next hears of the same step first and draws the page again, and a listener that is
  // changed in the middle of an event is not called for it.
  useEffect(() => {
    const back = () => onBack();
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);

  // The other ways out of the page, with typed prices: a link (the menu, "ניהול"), closing the tab, loading it again.
  const unsaved = changedCount > 0;
  const agrees = useEffectEvent(mayLeave);
  useEffect(() => {
    if (!unsaved) return;
    let agreed = false;
    const onUnload = (e: BeforeUnloadEvent) => { if (!agreed) { e.preventDefault(); e.returnValue = ""; } };
    const onLink = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.<HTMLAnchorElement>("a[href]");
      // A phone number, a new tab and a place in this page do not take him away.
      if (!a || !/^https?:$/.test(a.protocol) || a.target === "_blank" || e.ctrlKey || e.metaKey || e.shiftKey || (a.hash && a.pathname === window.location.pathname)) return;
      if (agrees()) { agreed = true; return; }
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("beforeunload", onUnload);
    window.addEventListener("click", onLink, true); // before the <Link> hears of it
    return () => { window.removeEventListener("beforeunload", onUnload); window.removeEventListener("click", onLink, true); };
  }, [unsaved]);

  // Closing has to bring the manager back to the collection he was editing.
  // Opening one renders the whole 962-product catalogue with infinite scroll
  // underneath it, so by the time he has picked his products the "סגירת עריכה"
  // button is thousands of pixels above him and there is no way out except
  // scrolling all the way back up. Close now scrolls the card back into view.
  // A plain function, not a useCallback: it must see the CURRENT pricing
  // drafts to ask about unsaved changes, and a memoized version would close
  // over the first render's empty state and never ask.
  const closeCollection = (id: string | null) => {
    // Leaving the whole editor while the pricing screen holds unsaved changes
    // goes through the same question as leaving the pricing screen itself.
    if (pricingMode && !closePricing()) return;
    setOpenId(null);
    openRef.current = null;
    memberList.current = new FreshList();
    setMembersBusy(false);
    setMembersErr(false);
    setMembers([]);
    if (!id) return;
    // After the panel unmounts, not before — otherwise we scroll to where the
    // card used to be.
    requestAnimationFrame(() => {
      document.getElementById(`col-${id}`)?.scrollIntoView({ block: "center", behavior: "smooth" });
      // Move focus with the eye. Whichever control closed the panel — Escape,
      // or the bar at the bottom — has just been unmounted or left behind, and
      // a keyboard user would otherwise land back on <body> and have to tab
      // through the entire page again to reach the card he was editing.
      // preventScroll so this does not fight the smooth scroll above.
      const toggle = document.getElementById(`col-toggle-${id}`) as HTMLButtonElement | null;
      toggle?.focus({ preventScroll: true });
    });
  };

  const openCollection = (c: Collection) => {
    if (openId === c.id) { closeCollection(c.id); return; }
    // The prices that are typed for the open one are that customer's. They must not come along.
    if (pricingMode && !closePricing()) return;
    setPriceEditId(null);
    setAnswer(null);
    setOpenId(c.id);
    openRef.current = c.id;
    memberList.current = new FreshList();
    setMembersErr(false);
    setMembers([]);
    setListOpen(false);
    loadMembers(c.id);
    // The editor of the one before may have stood above this card: all of its height is gone.
    if (openId) requestAnimationFrame(() => document.getElementById(`col-${c.id}`)?.scrollIntoView({ block: "start" }));
  };

  // Escape is the other way out, and the one a keyboard user reaches for.
  // Deliberately no dependency array: the handler calls plain functions that
  // read the live pricing drafts, so it re-binds every render instead of
  // freezing an early closure. One listener swap per render is nothing.
  useEffect(() => {
    if (!openId) return;
    const onKey = (e: KeyboardEvent) => {
      // Not while typing in the search box — Escape clears a search field
      // natively and stealing it would be worse than useless.
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA")) return;
      // One layer per press: the pricing screen closes back to the editor
      // (asking about unsaved changes), only then does the editor close.
      if (e.key === "Escape") {
        if (pricingMode) { closePricing(); return; }
        closeCollection(openId);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  /** An answer may come when he is in another list already: then it says which one it is about, and never "this list". */
  const theList = (id: string) => (openRef.current === id ? "קטלוג" : `קטלוג ״${collections.find((c) => c.id === id)?.name ?? ""}״`);

  /** "<collection>:<product>" of every addition and removal that is on its way: its button says so, and a second press does nothing. */
  const [moving, setMoving] = useState<ReadonlySet<string>>(new Set());
  const move = (key: string, on: boolean) => setMoving((s) => { const n = new Set(s); if (on) n.add(key); else n.delete(key); return n; });

  const addProduct = async (p: ProductRow) => {
    const to = openId, key = `${to}:${p.id}`;
    if (!to || moving.has(key)) return;
    move(key, true);
    // sort_order: append at the end, behind those that are on their way.
    const { error } = await supabase
      .from("collection_products")
      .insert({ collection_id: to, product_id: p.id, sort_order: members.length + moving.size });
    if (!mountedRef.current) return;
    move(key, false);
    // In the list already (another tab) is no failure: the read below shows it.
    if (error && !/duplicate|unique/i.test(error.message)) { setErr(`״${p.name}״ לא נוסף ל${theList(to)}. בדקו את החיבור ונסו שוב.`); return; }
    if (!error) confirmMembers(to, (m) => (m.some((x) => x.id === p.id) ? m : [...m, { ...p, barcode: null, col_price: null, glob_price: null, added_at: new Date().toISOString() }]));
    // Refresh in the background: the count on the card, and the member's
    // glob_price (the optimistic row above assumes it has none).
    loadCollections();
    loadMembers(to);
  };

  // ---- everything at once ----------------------------------------------------
  // bulkBusy is the progress text on the button while the add runs (null =
  // idle); lastBulk remembers exactly which rows the LAST bulk add inserted
  // so "ביטול" can take back precisely those — never a product that was in
  // the catalogue before, never one that has since been priced by hand.
  const [bulkBusy, setBulkBusy] = useState<string | null>(null);
  const [lastBulk, setLastBulk] = useState<{ collectionId: string; ids: string[] } | null>(null);

  const addAllShown = async (f: BrowserFilter) => {
    const col = collections.find((c) => c.id === openId);
    if (!openId || bulkBusy || !col) return;
    const scope = f.query.trim()
      ? `שתואמים את החיפוש ״${f.query.trim()}״`
      : f.category !== "all" ? `בקטגוריה ״${f.category}״` : "באתר";
    if (!window.confirm(`${f.total === 1 ? "להוסיף את המוצר שנמצא" : `להוסיף את כל ${num(f.total)} המוצרים ${scope}`} לקטלוג ״${col.name}״?\nמוצרים שכבר בקטלוג לא ישתנו, והמחירים המותאמים שלהם נשארים.`)) return;
    setErr("");
    setBulkBusy("אוסף…");
    const collectionId = openId;
    let ids: string[];
    try {
      ids = await fetchAllMatchingIds(f.query, f.category);
    } catch {
      if (mountedRef.current) { setBulkBusy(null); setErr("איסוף המוצרים נכשל — לא נוסף כלום. בדקו את החיבור ונסו שוב."); }
      return;
    }
    if (!mountedRef.current) return;
    const have = new Set(members.map((m) => m.id));
    const fresh = ids.filter((id) => !have.has(id));
    if (fresh.length === 0) {
      setBulkBusy(null);
      setNotice("כל המוצרים האלה כבר בקטלוג.");
      return;
    }
    // Appended after the existing members, in the grid's order. Insert-only:
    // ignoreDuplicates means a row that appeared meanwhile (another tab, a
    // second manager) is left exactly as it is, price included.
    // One added_at for the whole add, set here rather than left to the
    // column default: the chunks are separate requests, so now() would give
    // 856 products three different timestamps and the pricing screen (newest
    // first) would show the last chunk above the first. One add = one moment.
    const stamp = new Date().toISOString();
    const rows = fresh.map((id, i) => ({ collection_id: collectionId, product_id: id, sort_order: members.length + i, added_at: stamp }));
    const added: string[] = [];
    let failed = false;
    for (const part of chunks(rows, WRITE_CHUNK)) {
      setBulkBusy(`מוסיף ${num(added.length)}/${num(fresh.length)}…`);
      const { data, error } = await supabase
        .from("collection_products")
        .upsert(part, { onConflict: "collection_id,product_id", ignoreDuplicates: true })
        .select("product_id");
      if (error) { failed = true; break; }
      for (const r of (data ?? []) as { product_id: string }[]) added.push(r.product_id);
    }
    // Not inside the loop: he said yes to all of them, and going on to another page left him with the first hundred.
    if (!mountedRef.current) return;
    setBulkBusy(null);
    if (added.length > 0) setLastBulk({ collectionId, ids: added });
    if (failed) {
      const still = openRef.current === collectionId, where = still ? "" : ` ל${theList(collectionId)}`;
      setErr(added.length === 0
        ? `ההוספה${where} נכשלה — לא נוסף כלום.`
        : `נוספו ${num(added.length)} מתוך ${num(fresh.length)}${where} ואז ההוספה נכשלה. אפשר ללחוץ שוב${still ? "" : " שם"} — מה שכבר נוסף לא יוכפל.`);
    } else {
      setNotice(`${added.length === 1 ? "נוסף מוצר אחד" : `נוספו ${num(added.length)} מוצרים`} לקטלוג ״${col.name}״. עכשיו אפשר לעבור ל״שינוי מחירים״ ולתמחר את כולם בבת אחת.`);
    }
    loadCollections();
    loadMembers(collectionId);
  };

  // Takes back the last bulk add and nothing else: the delete is filtered to
  // this collection AND to the exact ids that add inserted. Those rows were
  // created seconds ago with no custom price, so nothing the manager typed can
  // be lost. Any price he set on one of them since is the one thing that
  // would be — so the confirm says so.
  const undoBulkAdd = async () => {
    if (!lastBulk || bulkBusy || lastBulk.collectionId !== openId) return;
    const priced = members.filter((m) => lastBulk.ids.includes(m.id) && m.col_price != null).length;
    const warn = priced > 0 ? `\nשימו לב: ${priced === 1 ? "לאחד" : `ל־${num(priced)}`} מהם כבר נקבע מחיר מותאם, והוא יימחק איתם.` : "";
    if (!window.confirm(`להסיר מהקטלוג את ${lastBulk.ids.length === 1 ? "המוצר שנוסף" : `${num(lastBulk.ids.length)} המוצרים שנוספו`} עכשיו?${warn}`)) return;
    setErr("");
    setBulkBusy("מסיר…");
    const collectionId = lastBulk.collectionId;
    let removed = 0;
    let failed = false;
    for (const part of chunks(lastBulk.ids, READ_CHUNK)) {
      const { data, error } = await supabase
        .from("collection_products")
        .delete()
        .eq("collection_id", collectionId)
        .in("product_id", part)
        .select("product_id");
      if (error) { failed = true; break; }
      removed += (data ?? []).length;
    }
    if (!mountedRef.current) return;
    setBulkBusy(null);
    if (failed) {
      setErr(removed === 0 ? `ההסרה נכשלה — ה${theList(collectionId)} לא השתנה.` : `הוסרו ${num(removed)} מה${theList(collectionId)} ואז ההסרה נכשלה — אפשר ללחוץ שוב.`);
      setLastBulk({ collectionId, ids: lastBulk.ids.slice(removed) });
    } else {
      setLastBulk(null);
      setNotice(`${removed === 1 ? "הוסר מוצר אחד" : `הוסרו ${num(removed)} מוצרים`} — ה${theList(collectionId)} חזר למה שהיה לפני ההוספה.`);
    }
    loadCollections();
    loadMembers(collectionId);
  };

  // The rule row on the pricing screen. It only writes DRAFTS.
  // ruleScope: "all", or one category name — the owner prices a chain's
  // catalogue category by category (a different margin on branded goods than
  // on spinners), so a rule can be aimed at one category and the next rule at
  // another, and the drafts MERGE: applying to סביבונים never touches what a
  // previous rule filled for מותגים. One save at the end covers all of them.
  const [ruleMode, setRuleMode] = useState<RuleMode>("discount");
  const [ruleValue, setRuleValue] = useState("");
  const [ruleScope, setRuleScope] = useState("all");

  // The categories actually present in THIS catalogue, with counts — the
  // scope options. Computed from members, so a category with no member is
  // never offered and the count is what the rule would touch. In Rivhit's
  // group order (1, 2, 3 …), like every other category list on the site.
  const memberCats = (() => {
    const m = new Map<string, { n: number; g: number }>();
    for (const x of members) {
      const c = x.category || "ללא קטגוריה";
      const e = m.get(c) ?? { n: 0, g: Number.MAX_SAFE_INTEGER };
      e.n++; e.g = Math.min(e.g, x.group_id ?? Number.MAX_SAFE_INTEGER);
      m.set(c, e);
    }
    return [...m.entries()].sort((a, b) => a[1].g - b[1].g || b[1].n - a[1].n).map(([name, e]) => [name, e.n] as [string, number]);
  })();
  /** The category that was chosen for the list before may not exist in this one. What the field shows is what the rule works on. */
  const ruleOn = memberCats.some(([name]) => name === ruleScope) ? ruleScope : "all";
  const inScope = (m: MemberRow) => ruleOn === "all" || (m.category || "ללא קטגוריה") === ruleOn;

  // The pricing list: newest additions first. The owner's father adds
  // products and then goes to price them; with the list in catalogue order
  // the ones he just added were at the very bottom, under everything already
  // priced. Products added together (one bulk add = one timestamp) keep the
  // catalogue's order among themselves. The customer's link is untouched —
  // it still follows sort_order.
  const addedAt = (m: MemberRow) => (m.added_at ? Date.parse(m.added_at) : 0);
  const pricingOrder = [...members].sort((a, b) => addedAt(b) - addedAt(a)); // sort() keeps the order of equals

  // A product that was added a moment ago has no regular price yet until the list is read again (see addProduct).
  const ruleWaits = batchBusy || membersBusy || membersErr;
  const fillByRule = () => {
    if (ruleWaits) return;
    const v = Number(ruleValue.trim().replace("٫", ".").replace(",", "."));
    if (ruleValue.trim() === "" || !Number.isFinite(v)) { setErr("צריך מספר בשדה הכלל — למשל 10."); return; }
    if (ruleMode === "discount" && (v <= 0 || v >= 100)) { setErr("אחוז ההנחה חייב להיות גדול מ־0 וקטן מ־100."); return; }
    if (ruleMode === "markup" && (v <= 0 || v > 1000)) { setErr("אחוז התוספת חייב להיות גדול מ־0, ועד 1,000."); return; }
    if (ruleMode === "fixed" && (v <= 0 || v > 999999)) { setErr(v > 0 ? "המחיר גבוה מדי." : "מחיר קבוע חייב להיות גדול מאפס."); return; }
    const targets = members.filter(inScope);
    if (targets.length === 0) { setErr("אין מוצרים בקטגוריה הזאת בקטלוג."); return; }
    const next: Record<string, string> = {};
    let skipped = 0;
    for (const m of targets) {
      const p = priceByRule(ruleMode, v, m.glob_price ?? m.price);
      if (p == null) { skipped++; continue; }
      next[m.id] = String(p);
    }
    // Merge, never replace: a rule aimed at one category must leave the
    // fields another rule (or the manager's hand) already filled alone.
    setPriceDrafts((d) => ({ ...d, ...next }));
    const n = Object.keys(next).length;
    const what = ruleMode === "fixed" ? `מחיר קבוע ${ils(v)} מולא` : `${ruleMode === "discount" ? "הנחה" : "תוספת"} של ${v}% מהמחיר הרגיל מולאה`;
    const where = ruleOn === "all" ? "" : ` בקטגוריה ״${ruleOn}״`;
    setNotice(`${what} ${n === 1 ? "בשדה אחד" : `ב־${num(n)} שדות`}${where}${skipped > 0 ? ` (${skipped === 1 ? "אחד דולג" : `${num(skipped)} דולגו`} — יצא מחיר אפס)` : ""}. עדיין לא נשמר כלום: עוברים על המחירים, מתקנים מה שצריך ושומרים.`);
  };

  const clearFill = () => {
    if (changedCount > 0 && !window.confirm(`למחוק ${countHe(changedCount, "שינוי אחד שלא נשמר", "שינויים שלא נשמרו")} ולחזור למחירים השמורים?`)) return;
    setPriceDrafts({});
    setNotice("");
  };

  const removeProduct = async (p: ProductRow) => {
    const from = openId, key = `${from}:${p.id}`;
    if (!from || moving.has(key)) return;
    const own = members.find((m) => m.id === p.id)?.col_price;
    if (own != null && !window.confirm(`בקטלוג הזה נקבע ל״${p.name}״ מחיר ${ils(own)}, והוא יימחק יחד עם המוצר. להסיר?`)) return;
    move(key, true);
    const { error } = await supabase
      .from("collection_products")
      .delete()
      .eq("collection_id", from)
      .eq("product_id", p.id);
    if (!mountedRef.current) return;
    move(key, false);
    if (error) { setErr(`״${p.name}״ לא הוסר מה${theList(from)}. בדקו את החיבור ונסו שוב.`); return; }
    confirmMembers(from, (m) => m.filter((x) => x.id !== p.id));
    setRemoved((n) => n + 1);
    setNotice(`״${p.name}״ הוסר מה${theList(from)}.`);
    loadCollections();
  };

  // ---- per-product price in THIS collection --------------------------------
  // One editor at a time: which product's price is being edited, and the raw
  // text as typed. The value is parsed only on save — never clamped or
  // stripped first (D-014: stripping the minus is what turned "-15" into 15).
  //
  // The key is "card:<id>" / "row:<id>", not the bare product id: the same
  // product renders BOTH as a browser card and as a member row, and a bare id
  // opened two identical editors at once — two autofocus inputs mirroring one
  // draft. The editor opens only where the manager clicked.
  const [priceEditId, setPriceEditId] = useState<string | null>(null);
  const [priceDraft, setPriceDraft] = useState("");
  const [priceBusy, setPriceBusy] = useState(false);
  /** What is wrong with the number: beside its own field, because the keyboard of the phone covers the bar below. */
  const [priceErr, setPriceErr] = useState<{ at: string | null; text: string } | null>(null);

  const startPriceEdit = (m: MemberRow, src: "card" | "row") => {
    setPriceEditId(`${src}:${m.id}`);
    setPriceErr(null);
    setPriceDraft(m.col_price != null ? String(m.col_price) : "");
  };

  // .select() so we can tell "saved" from "matched no row" (product removed in
  // another tab): PostgREST reports both as success. Returns whether the row
  // was really written.
  const writeColPrice = async (to: string, productId: string, value: number | null): Promise<boolean> => {
    const { data, error } = await supabase
      .from("collection_products")
      .update({ price_override: value })
      .eq("collection_id", to)
      .eq("product_id", productId)
      .select("product_id");
    if (error || !data || data.length === 0) return false;
    confirmMembers(to, (ms) => ms.map((x) => (x.id === productId ? { ...x, col_price: value } : x)));
    return true;
  };

  const saveColPrice = async (m: MemberRow) => {
    if (!openId || priceBusy) return;
    const to = openId, at = priceEditId;
    const parsed = parsePriceInput(priceDraft);
    if (!parsed.ok) { setPriceErr({ at, text: parsed.error }); return; }
    const value = parsed.value;
    if (value != null) {
      const list = m.glob_price ?? m.price;
      // A tenth of the regular price or less is almost always a missing
      // digit (1.29 for 12.90). Confirm with both numbers in the question.
      if (tooLow(value, list) &&
          !window.confirm(`המחיר שהוקלד, ${ils(value)}, הוא עשירית מהמחיר הרגיל (${ils(list)}) או פחות. לקבוע אותו בכל זאת?`)) {
        return;
      }
    }
    setPriceBusy(true);
    setPriceErr(null);
    const okWrite = await writeColPrice(to, m.id, value);
    if (!mountedRef.current) return;
    setPriceBusy(false);
    // On a slow line he may be in the field of another product by now, or in another list.
    const still = openRef.current === to, where = still ? "" : ` ב${theList(to)}`;
    if (!okWrite) {
      setPriceErr({ at, text: "המחיר לא נשמר. נסו שוב." });
      setErr(`״${m.name}״: שמירת המחיר${where} נכשלה — המחיר הקודם נשאר כפי שהיה.`);
      return;
    }
    setPriceEditId((now) => (now === at ? null : now));
    setNotice(value == null
      ? `״${m.name}״ חזר למחיר הרגיל${where}.`
      : `נקבע מחיר ${ils(value)} ל״${m.name}״${where || " בקטלוג הזה"} בלבד.`);
  };

  const saveAllPrices = async () => {
    if (batchBusy || !openId) return;
    type Change = { m: MemberRow; value: number | null; typed: string };
    const changes: Change[] = [];
    // Validate EVERYTHING before writing ANYTHING — a batch that half-saves
    // and then errors leaves the manager guessing which prices are live.
    for (const m of members) {
      if (!draftChanged(m)) continue;
      const typed = priceDrafts[m.id] ?? "";
      const parsed = parsePriceInput(typed);
      if (!parsed.ok) {
        setErr(`״${m.name}״: ${parsed.error} — לא נשמר אף מחיר.`);
        // Shown, but without the cursor: the keyboard of a phone would cover the answer.
        setBadPrice(m.id);
        // At the top: on a small phone the middle is behind the bar, which has just grown by the answer.
        document.getElementById(`price-${m.id}`)?.scrollIntoView({ block: "start" });
        return;
      }
      changes.push({ m, value: parsed.value, typed });
    }
    if (changes.length === 0) return;
    const cheap = changes.filter(({ m, value }) => value != null && tooLow(value, m.glob_price ?? m.price));
    if (cheap.length > 0) {
      // Eight of them: a phone cuts a long question off, and the question itself is its last line.
      const lines = cheap.slice(0, 8).map(({ m, value }) => `${m.name}: ${ils(value!)} (רגיל ${ils(m.glob_price ?? m.price)})`);
      if (cheap.length > 8) lines.push(cheap.length === 9 ? "ועוד אחד" : `ועוד ${num(cheap.length - 8)}`);
      if (!window.confirm(`${cheap.length === 1 ? "מחיר אחד הוא" : `${num(cheap.length)} מחירים הם`} עשירית מהמחיר הרגיל או פחות:\n${lines.join("\n")}\nלשמור בכל זאת?`)) return;
    }
    setBatchBusy(true);
    const saved = new Set<string>();
    const collectionId = openId;
    // Chunked upserts, in order. This used to be one PATCH per product,
    // sequential — fine for the tens of rows a hand-built catalogue had, and
    // minutes for the 856 a rule fills. An upsert on the primary key updates
    // the row's price and touches nothing else; the returned ids say exactly
    // which rows were written, so whatever was not saved is reported by name.
    for (const part of chunks(changes, WRITE_CHUNK)) {
      const { data, error } = await supabase
        .from("collection_products")
        .upsert(part.map(({ m, value }) => ({ collection_id: collectionId, product_id: m.id, price_override: value })), { onConflict: "collection_id,product_id" })
        .select("product_id");
      if (!mountedRef.current) return;
      const written = new Set(error ? [] : ((data ?? []) as { product_id: string }[]).map((r) => r.product_id));
      for (const { m, value, typed } of part) {
        if (!written.has(m.id)) continue;
        saved.add(m.id);
        confirmMembers(collectionId, (ms) => ms.map((x) => (x.id === m.id ? { ...x, col_price: value } : x)));
        // What he typed over it while it was being saved is the next change, not this one.
        if (openRef.current === collectionId) setPriceDrafts((d) => { if (d[m.id] !== typed) return d; const nd = { ...d }; delete nd[m.id]; return nd; });
      }
      if (error) break; // the rest keep their drafts; the report below says so
    }
    setBatchBusy(false);
    // He may have gone on to another list meanwhile: then the answer says which one it is about.
    const still = openRef.current === collectionId, where = still ? "" : ` ב${theList(collectionId)}`;
    const failed = changes.filter(({ m }) => !saved.has(m.id)).map(({ m }) => m.name);
    if (failed.length > 0) {
      const named = failed.slice(0, 8).join(", ") + (failed.length > 8 ? ` ועוד ${num(failed.length - 8)}` : "");
      setErr(`${saved.size > 0 ? `${countSaved(saved.size)}${where}, ו${failed.length === 1 ? "אחד לא נשמר" : `־${num(failed.length)} לא נשמרו`}` : `${failed.length === 1 ? "המחיר לא נשמר" : "המחירים לא נשמרו"}${where}`}: ${named}. המחירים הקודמים נשארו${still ? ", והשדות עדיין מלאים כדי לשמור שוב" : ""}.`);
    } else {
      setNotice(`${countSaved(saved.size)}${where || " בקטלוג"}.`);
    }
  };

  // The collection the bottom bar is describing (null when nothing is open).
  const openCollectionRow = openId ? collections.find((c) => c.id === openId) ?? null : null;

  // Buttons that change their name or their place right under the finger are not for the second half of a double tap: it
  // turned a link off and on again, and removed the next product of the list as well.
  const cardGuard = useTapGuard(busy ? null : `${openId} ${collections.map((c) => `${c.id}${c.is_active}${c.show_prices}`).join()}`);
  const barGuard = useTapGuard(String(pricingMode));
  const [removed, setRemoved] = useState(0);
  const rowGuard = useTapGuard(String(removed));

  if (loading || !isManager) return <AdminFrame title="קטלוגים מותאמים ללקוחות" crumb="קטלוגים ללקוחות" width={1100} />;

  const membersById = new Map(members.map((m) => [m.id, m]));

  // What the customer opening THIS link will pay for a member product —
  // the same chain the catalog_collection RPC computes, kept in one place so
  // the number the manager sees while pricing is the number the link shows.
  const effectivePrice = (m: MemberRow): number => {
    if (m.col_price != null) return m.col_price;
    const list = m.glob_price ?? m.price;
    const d = Number(openCollectionRow?.discount_percent) || 0;
    if (d <= 0) return list;
    return Math.max(list > 0 ? 0.01 : 0, Math.round(list * (100 - d)) / 100);
  };

  // One click: the catalogue he is editing becomes an .xlsx — image, name,
  // full barcode, the price THIS catalogue shows, and an empty "מחיר רשת"
  // column to fill by hand. exceljs (~1MB) loads only on the click.
  const exportExcel = async () => {
    // membersBusy guards the window right after addProduct: the optimistic row
    // has no barcode and no global price yet, and an export taken then would
    // write an sku-less barcode column and a wrong price for that product. The
    // same when that read failed (membersErr).
    if (exporting || membersBusy || membersErr || !openCollectionRow || members.length === 0) return;
    setExporting("מכין…");
    try {
      const { exportCollectionExcel } = await import("../../../lib/collectionExcel");
      // The customer's link shows only active members (catalog_collection
      // filters on p.is_active), so the file handed to the same chain must
      // match it. Skipping silently would be its own lie, hence the notice.
      const visible = members.filter((m) => m.is_active !== false);
      const skipped = members.length - visible.length;
      const { imagesFailed } = await exportCollectionExcel(
        openCollectionRow.name,
        visible.map((m) => ({
          name: m.name,
          // barcode, then sku. In THIS catalogue the barcode lives in the sku
          // field: measured live, 0 of 1,010 active products have anything in
          // products.barcode, while 998 have an sku that is a plain 8-14 digit
          // EAN (the Rivhit sync fills sku from item_part_num falling back to
          // barcode). A barcode-only column exported 1,010 empty cells — the
          // owner opened the file and reported "no barcodes". The earlier
          // review worry about an sku masquerading as a barcode is real only
          // for non-numeric skus, which the owner can spot at a glance.
          barcode: m.barcode || m.sku || "",
          price: effectivePrice(m),
          // The site's own copy first (it is there when Rivhit is down), else
          // the proxy. 480 is the size every screen uses; the canvas downscales it.
          imageUrl: mirrorSrc(m.picture_link, 480, m.rotation_override) || (m.picture_link ? rivhitImg(m.picture_link, 480, m.rotation_override ?? 0) : ""),
        })),
        (done, total) => setExporting(`${done}/${total} תמונות…`),
      );
      setNotice([
        `קובץ האקסל של ״${openCollectionRow.name}״ ירד — ${countHe(visible.length, "מוצר אחד", "מוצרים")}${imagesFailed === 0 ? "" : imagesFailed === 1 ? ", אבל תמונה אחת לא נטענה ונשארה ריקה" : `, אבל ${num(imagesFailed)} תמונות לא נטענו ונשארו ריקות`}.`,
        skipped === 1 ? "מוצר אחד לא נכלל כי הוא לא מופיע ללקוח." : skipped > 1 && `${num(skipped)} מוצרים לא נכללו כי הם לא מופיעים ללקוח.`,
        // The chain does not see them in the link, and whoever forwards the file shows them.
        !openCollectionRow.show_prices && "שימו לב: בקובץ יש מחירים, למרות שהקישור מוגדר בלי מחירים.",
      ].filter(Boolean).join(" "));
    } catch {
      setErr("יצירת קובץ האקסל נכשלה — נסו שוב.");
    } finally {
      setExporting(null);
    }
  };

  // Excel's green (#107C41) + a simplified white-tile/green-X mark, so the
  // button reads as "Excel" from across the room — the owner's explicit ask.
  // (Drawn inline; we do not ship Microsoft's actual trademarked logo.)
  const excelButton = (compact = false) => {
    const disabled = !!exporting || membersBusy || membersErr;
    return (
      <button
        onClick={exportExcel}
        disabled={disabled}
        style={{
          display: "inline-flex", alignItems: "center", gap: "0.45rem",
          fontFamily: tokens.rubik, fontWeight: 800, fontSize: compact ? "0.85rem" : "0.9rem",
          color: "#fff", background: "#107C41", border: "none",
          padding: compact ? "0.45rem 0.9rem" : "0.65rem 1.1rem", borderRadius: 10,
          cursor: disabled ? "default" : "pointer", opacity: disabled ? 0.6 : 1,
          minHeight: 44, whiteSpace: "nowrap",
          boxShadow: compact ? "none" : "0 2px 10px rgba(16,124,65,0.35)",
        }}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
          <rect x="1" y="1" width="22" height="22" rx="4" fill="#fff" />
          <text x="12" y="17.5" textAnchor="middle" fontFamily="Arial, sans-serif" fontWeight="900" fontSize="15" fill="#107C41">X</text>
        </svg>
        {exporting ? exporting : "ייצוא לאקסל"}
      </button>
    );
  };

  const wrongPrice = priceErr && priceErr.at === priceEditId ? priceErr.text : "";
  const priceEditor = (m: MemberRow) => (
    // It stays inside the card: a card on the phone is narrower than the field and its two buttons.
    <div style={{ display: "grid", gap: "0.3rem", minWidth: 0 }}>
      <div style={{ display: "flex", alignItems: "center", gap: "0.35rem", flexWrap: "wrap" }}>
        <input
          autoFocus
          onFocus={(e) => e.currentTarget.select()} // the next number takes the place of this one, it does not go behind it
          dir="ltr"
          inputMode="decimal"
          aria-label={`מחיר מותאם ל${m.name}`}
          aria-invalid={!!wrongPrice}
          placeholder={ils(m.glob_price ?? m.price)}
          value={priceDraft}
          onChange={(e) => { setPriceDraft(e.target.value); setPriceErr(null); }}
          onKeyDown={(e) => {
            if (e.key === "Enter") { e.preventDefault(); saveColPrice(m); }
            // Escape closes the editor, not the whole collection — the page
            // handler already ignores keys typed inside inputs.
            if (e.key === "Escape") setPriceEditId(null);
          }}
          style={{ flex: "1 1 84px", minWidth: 0, width: 84, minHeight: 44, fontFamily: tokens.assistant, fontSize: "0.9rem", padding: "0.4rem 0.5rem", borderRadius: 8, border: `1px solid ${wrongPrice ? "#C0143C" : tokens.border}`, background: tokens.surface, color: tokens.text }}
        />
        <button onClick={() => saveColPrice(m)} disabled={priceBusy} style={{ ...miniBtn, padding: "0.45rem 0.5rem", background: "#1A7A4D", color: "#fff", border: "none", opacity: priceBusy ? 0.6 : 1 }}>
          {priceBusy ? "שומר…" : "שמירה"}
        </button>
        <button onClick={() => setPriceEditId(null)} style={{ ...miniBtn, padding: "0.45rem 0.5rem" }}>ביטול</button>
      </div>
      {/* The margin: not behind the bar below. */}
      {wrongPrice && <span ref={intoView} role="alert" style={{ fontFamily: tokens.assistant, fontSize: "0.78rem", color: "#C0143C", scrollMarginBottom: "13rem" }}>{wrongPrice}</span>}
      <span style={{ fontFamily: tokens.assistant, fontSize: "0.72rem", color: tokens.dim }}>
        ריק = חזרה למחיר הרגיל
        {Number(openCollectionRow?.discount_percent) > 0 ? " · מחיר מותאם הוא סופי — הנחת הקטלוג לא חלה עליו" : ""}
      </span>
      {openCollectionRow && !openCollectionRow.show_prices && (
        <span style={{ fontFamily: tokens.assistant, fontSize: "0.72rem", color: "#C0143C" }}>
          ⚠ הקישור מוגדר בלי מחירים — המחיר ייראה רק אם מדליקים ״להציג מחירים״.
        </span>
      )}
    </div>
  );

  // One line of truth about a member's price: the custom one when set, the
  // regular one (after the collection discount) when not.
  const priceLine = (m: MemberRow) => (
    m.col_price != null ? (
      <span style={{ fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.8rem", color: "#1A7A4D" }}>
        {ils(m.col_price)} · מחיר מותאם
      </span>
    ) : (
      <span style={{ fontFamily: tokens.assistant, fontSize: "0.78rem", color: tokens.dim }}>
        {ils(effectivePrice(m))}
        {Number(openCollectionRow?.discount_percent) > 0 ? ` (אחרי הנחת ${Number(openCollectionRow?.discount_percent)}%)` : ""}
      </span>
    )
  );
  /** Hidden from the shop or sold out since it was added: the customer's link leaves it out, and his count is smaller. */
  const goneBadge = (m: MemberRow) => m.is_active === false && (
    <span style={{ fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.65rem", color: "#C0143C", background: "rgba(192,20,60,0.10)", border: "1px solid rgba(192,20,60,0.3)", borderRadius: 999, padding: "0.1rem 0.45rem", whiteSpace: "nowrap" }}>
      לא מופיע ללקוח
    </span>
  );
  const gone = members.filter((m) => m.is_active === false).length;
  /** Above the shop and above the prices. */
  const notRead = membersErr && openId && (
    <p role="alert" style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: "#C0143C", marginTop: "0.5rem" }}>
      {unknown ? "רשימת המוצרים לא נטענה." : "הרשימה לא התעדכנה, ואולי חסרים בה מחירים."} <button onClick={() => loadMembers(openId)} disabled={membersBusy} style={miniBtn}>{membersBusy ? "טוען…" : "נסו שוב"}</button>
    </p>
  );

  return (
    <>
      <SiteHeader />
      <main
        id="main-content"
        tabIndex={-1}
        style={{
          maxWidth: 1100,
          margin: "0 auto",
          // Extra room at the bottom while the fixed back bar is up, so it
          // never covers the last row of the product list.
          // 12rem while a collection is open: the bar carries up to three
          // buttons and wraps on a narrow phone — measured 172px at 320px,
          // so 11rem (176px) left only 4px of headroom before the bar would
          // start covering the last product row.
          padding: `clamp(1.25rem,4vw,2.5rem) clamp(1rem,4vw,2.5rem) ${openId ? "12rem" : "5rem"}`,
        }}
      >
        {/* The way back, always on screen.
            While a collection is open the page below it is the entire 962-product
            catalogue with infinite scroll, so every control at the top of the card
            — including "סגירת עריכה" — is unreachable without scrolling back up
            past everything just added. This bar is fixed to the bottom of the
            viewport for exactly as long as a collection is open, and it doubles as
            the live count, which otherwise also lives far below the fold.

            It is rendered HERE, at the top of <main>, and not next to the footer
            where it visually sits. Being position:fixed the DOM position costs
            nothing visually, but it decides two things that are not free: the bar
            was tab stop 63 of 69, behind every product card in the catalogue, and
            it sat outside every landmark, so a screen-reader user browsing by
            region never reached it at all. */}
        {openCollectionRow && (
          <div
            role="region"
            aria-label="הקטלוג שנערך כרגע"
            onClickCapture={barGuard.onClickCapture}
            style={{
              position: "fixed", insetInline: 0, bottom: 0, zIndex: 90,
              background: "rgba(255,255,255,0.97)", backdropFilter: "blur(8px)",
              borderTop: `1px solid ${tokens.border}`,
              boxShadow: "0 -6px 20px rgba(20,16,32,0.10)",
              padding: "0.7rem clamp(1rem,4vw,2.5rem)",
              paddingBottom: "max(0.7rem, env(safe-area-inset-bottom))",
              display: "flex", alignItems: "center", gap: "0.8rem", flexWrap: "wrap",
            }}
          >
            <Answer said={answer} say={setAnswer} inBar />
            <div style={{ flex: 1, minWidth: 150 }}>
              <div style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "0.95rem", color: tokens.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {openCollectionRow.name}
              </div>
              <div style={{ fontFamily: tokens.assistant, fontSize: "0.82rem", color: tokens.dim }}>
                {membersBusy ? "טוען…"
                  : unknown ? "הרשימה לא נטענה"
                  : `${countHe(members.length, "מוצר אחד", "מוצרים")} בקטלוג${gone === 0 ? "" : gone === 1 ? " · אחד לא מופיע ללקוח" : ` · ${num(gone)} לא מופיעים ללקוח`}${membersErr ? " · הרשימה לא התעדכנה" : ""}`}
              </div>
            </div>
            {pricingMode ? (
              <>
                <button
                  onClick={saveAllPrices}
                  disabled={changedCount === 0 || batchBusy}
                  style={{
                    fontFamily: tokens.rubik, fontWeight: 800, fontSize: "0.9rem",
                    color: "#fff", background: "#1A7A4D", border: "none",
                    padding: "0.7rem 1.2rem", borderRadius: 999,
                    cursor: changedCount === 0 || batchBusy ? "default" : "pointer",
                    opacity: changedCount === 0 || batchBusy ? 0.55 : 1,
                    minHeight: 44, whiteSpace: "nowrap",
                  }}
                >
                  {batchBusy ? "שומר…" : changedCount === 1 ? "שמירת מחיר אחד" : changedCount > 1 ? `שמירת ${num(changedCount)} מחירים` : "שמירת מחירים"}
                </button>
                <button
                  onClick={() => closePricing()}
                  style={{
                    fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.9rem",
                    color: tokens.text, background: "#fff", border: `1px solid ${tokens.border}`,
                    padding: "0.7rem 1.2rem", borderRadius: 999, cursor: "pointer",
                    minHeight: 44, whiteSpace: "nowrap",
                  }}
                >
                  → חזרה לבחירת מוצרים
                </button>
              </>
            ) : (
              <>
                {members.length > 0 && (
                  <button
                    onClick={openPricing}
                    style={{
                      fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.9rem",
                      color: tokens.text, background: "#fff", border: `1px solid ${tokens.border}`,
                      padding: "0.7rem 1.2rem", borderRadius: 999, cursor: "pointer",
                      minHeight: 44, whiteSpace: "nowrap",
                    }}
                  >
                    ₪ שינוי מחירים
                  </button>
                )}
                {/* The export lives HERE too, in the always-visible bar. Its
                    first home was beside the "בקטלוג" header — below the whole
                    962-product browser — and the owner refreshed, looked, and
                    reasonably concluded it did not exist. */}
                {members.length > 0 && excelButton()}
                <button
                  onClick={() => closeCollection(openId)}
                  style={{
                    fontFamily: tokens.rubik, fontWeight: 800, fontSize: "0.9rem",
                    color: "#fff", background: tokens.accent, border: "none",
                    // Room for this one beside the Excel on a screen of 360 px, which most phones have. A third line of
                    // buttons takes 57 px from the products.
                    padding: "0.7rem 1rem", borderRadius: 999, cursor: "pointer",
                    minHeight: 44, whiteSpace: "nowrap",
                  }}
                >
                  → סיום וחזרה לרשימה
                </button>
              </>
            )}
          </div>
        )}

        <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.dim, marginBottom: "0.8rem" }}>
          <Link href="/admin/?tab=products" style={crumbLink}>ניהול</Link> · קטלוגים ללקוחות
        </div>
        <h1 style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "clamp(1.5rem,4vw,2.2rem)", color: tokens.text }}>
          קטלוגים מותאמים ללקוחות
        </h1>
        <p style={{ fontFamily: tokens.assistant, color: tokens.body, marginTop: "0.4rem", maxWidth: 640 }}>
          בונים קטלוג עם המוצרים שנבחרו ללקוח מסוים (למשל רשת), ושולחים לו קישור אחד.
          הלקוח רואה רק את המוצרים שבקטלוג — אפשר להוסיף ולהסיר בכל רגע והקישור נשאר אותו קישור.
        </p>

        {/* create */}
        <div style={{ marginTop: "1.4rem", border: `1px solid ${tokens.border}`, borderRadius: 16, background: "#fff", padding: "1rem", display: "flex", gap: "0.7rem", flexWrap: "wrap", alignItems: "center" }}>
          <input
            aria-label="שם הקטלוג החדש"
            placeholder="שם הקטלוג — למשל: רשת הצעצועים של רמי"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") createCollection(); }}
            style={{ flex: 1, minWidth: 220, fontFamily: tokens.assistant, fontSize: "1rem", padding: "0.7rem 0.9rem", borderRadius: 12, border: `1px solid ${tokens.border}`, background: tokens.surface, color: tokens.text }}
          />
          <label style={{ display: "flex", alignItems: "center", gap: "0.4rem", minHeight: 44, fontFamily: tokens.assistant, fontSize: "0.9rem", color: tokens.body, cursor: "pointer" }}>
            {/* The default checkbox renders 13x13 — half the WCAG 2.2 AA minimum.
                The label is clickable too, but the box is what a finger aims at. */}
            <input type="checkbox" checked={newPrices} onChange={(e) => setNewPrices(e.target.checked)} style={{ width: 24, height: 24, accentColor: tokens.accent, cursor: "pointer" }} />
            להציג מחירים בקישור
          </label>
          <button onClick={createCollection} disabled={creating || !newName.trim()} style={{ fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.9rem", color: "#fff", background: tokens.accent, border: "none", minHeight: 44, padding: "0.7rem 1.4rem", borderRadius: 999, cursor: "pointer", opacity: creating || !newName.trim() ? 0.6 : 1 }}>
            {creating ? "יוצר…" : "+ קטלוג חדש"}
          </button>
        </div>

        {/* With a list open the answer stands in the bar below. */}
        {!openCollectionRow && <Answer said={answer} say={setAnswer} />}

        {/* list */}
        {busy ? (
          <p style={{ fontFamily: tokens.assistant, color: tokens.dim, marginTop: "1.5rem" }}>טוען…</p>
        ) : collections.length === 0 && listErr ? (
          <div style={{ marginTop: "1.5rem" }}>
            <p role="alert" style={{ fontFamily: tokens.assistant, color: "#C0143C", marginBottom: "0.6rem" }}>טעינת הקטלוגים נכשלה.</p>
            <button onClick={loadCollections} style={miniBtn}>נסו שוב</button>
          </div>
        ) : collections.length === 0 ? (
          <p style={{ fontFamily: tokens.assistant, color: tokens.dim, marginTop: "1.5rem" }}>
            עוד אין קטלוגים — יוצרים אחד למעלה ומתחילים להוסיף מוצרים.
          </p>
        ) : (
          <div style={{ display: "grid", gap: "0.9rem", marginTop: "1.4rem" }}>
            {collections.map((c) => (
              // minWidth: 0 — a grid item defaults to min-width:auto and will not
              // shrink below the min-content width of what is inside it. What is
              // inside here, once the editor opens, is the whole product browser.
              <div key={c.id} id={`col-${c.id}`} style={{ minWidth: 0, border: `1px solid ${openId === c.id ? tokens.accent : tokens.border}`, borderRadius: 16, background: "#fff", padding: "1rem" }}>
                <div onClickCapture={cardGuard.onClickCapture} style={{ display: "flex", alignItems: "center", gap: "0.8rem", flexWrap: "wrap" }}>
                  <div style={{ flex: 1, minWidth: 200 }}>
                    <div style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.05rem", color: tokens.text }}>
                      {c.name}
                      {!c.is_active && <span style={{ fontFamily: tokens.assistant, fontWeight: 400, fontSize: "0.8rem", color: "#C0143C" }}> · כבוי</span>}
                    </div>
                    <div style={{ fontFamily: tokens.assistant, fontSize: "0.82rem", color: tokens.dim }}>
                      {countHe(c.n ?? 0, "מוצר אחד", "מוצרים")} · {c.show_prices ? "עם מחירים" : "בלי מחירים"}
                      {Number(c.discount_percent) > 0 ? ` · הנחה ${Number(c.discount_percent)}%` : ""}
                    </div>
                  </div>
                  {/* Both texts have their place, one of them is seen: the buttons beside it do not move. */}
                  <button onClick={() => copyLink(c)} style={{ ...miniBtn, display: "inline-grid", alignItems: "center" }}>
                    <span style={{ gridArea: "1 / 1", visibility: copied === c.id ? "hidden" : undefined }}>📋 העתקת קישור</span>
                    <span style={{ gridArea: "1 / 1", visibility: copied === c.id ? undefined : "hidden" }}>✓ הועתק</span>
                  </button>
                  <button onClick={() => togglePrices(c)} style={miniBtn}>{c.show_prices ? "להסתיר מחירים" : "להציג מחירים"}</button>
                  <button onClick={() => toggleActive(c)} style={{ ...miniBtn, color: c.is_active ? "#C0143C" : "#1A7A4D" }}>
                    {c.is_active ? "כיבוי הקישור" : "הפעלת הקישור"}
                  </button>
                  <button id={`col-toggle-${c.id}`} onClick={() => openCollection(c)} aria-expanded={openId === c.id} aria-controls={openId === c.id ? `col-editor-${c.id}` : undefined} style={{ ...miniBtn, background: openId === c.id ? tokens.accent : "#fff", color: openId === c.id ? "#fff" : tokens.text }}>
                    {openId === c.id ? "סגירת עריכה" : "עריכת מוצרים"}
                  </button>
                  {/* marginInlineStart:auto pushes to the inline END — on an
                      RTL page that is the LEFT edge, where the owner asked the
                      Excel button to live. Top of the card, no scrolling. */}
                  {openId === c.id && members.length > 0 && (
                    <span style={{ marginInlineStart: "auto" }}>{excelButton(true)}</span>
                  )}
                </div>

                {/* One-click discount on the whole catalogue. Applies to every
                    product in it, including ones added later. Only meaningful
                    when the link shows prices at all. */}
                <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap", marginTop: "0.7rem", paddingTop: "0.7rem", borderTop: `1px dashed ${tokens.border}` }}>
                  <span style={{ fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.85rem", color: tokens.text }}>הנחה על כל הקטלוג:</span>
                  {[10, 20, 30, 40, 50].map((pct) => (
                    <button
                      key={pct}
                      onClick={() => setDiscount(c, pct)}
                      aria-pressed={Number(c.discount_percent) === pct}
                      style={{
                        ...miniBtn,
                        background: Number(c.discount_percent) === pct ? "#1A7A4D" : "#fff",
                        color: Number(c.discount_percent) === pct ? "#fff" : tokens.text,
                        border: `1px solid ${Number(c.discount_percent) === pct ? "transparent" : tokens.border}`,
                      }}
                    >
                      {pct}%
                    </button>
                  ))}
                  <OtherDiscount key={String(c.discount_percent)} name={c.name} now={Number(c.discount_percent) || 0} onTake={(pct) => setDiscount(c, pct)} />
                  {Number(c.discount_percent) > 0 && (
                    <button onClick={() => setDiscount(c, 0)} style={{ ...miniBtn, color: "#C0143C" }}>ביטול ההנחה</button>
                  )}
                  {!c.show_prices && Number(c.discount_percent) > 0 && (
                    <span style={{ fontFamily: tokens.assistant, fontSize: "0.78rem", color: "#C0143C" }}>
                      ⚠ הקישור מוגדר בלי מחירים — ההנחה לא תיראה עד שמדליקים ״להציג מחירים״.
                    </span>
                  )}
                </div>

                {openId === c.id && pricingMode && (
                  <div
                    id={`col-editor-${c.id}`}
                    role="group"
                    aria-label={`שינוי מחירים בקטלוג ${c.name}`}
                    data-autoupdate={changedCount > 0 ? "wait" : undefined}
                    style={{ borderTop: `1px solid ${tokens.border}`, marginTop: "0.9rem", paddingTop: "0.9rem" }}
                  >
                    {/* The way back lives in the fixed bottom bar too, but the
                        owner reported "no back button" — on his phone he looked
                        at the top of the screen, where the title is, and the
                        bar at the bottom did not read as the way out. Same
                        closePricing (asks about unsaved changes), one more place. */}
                    <div style={{ display: "flex", alignItems: "center", gap: "0.6rem", flexWrap: "wrap" }}>
                      <button
                        onClick={() => closePricing()}
                        aria-label="חזרה לבחירת מוצרים"
                        style={{ ...miniBtn, whiteSpace: "nowrap" }}
                      >
                        → חזרה
                      </button>
                      <div style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.05rem", color: tokens.text }}>
                        ₪ שינוי מחירים — {countHe(members.length, "מוצר אחד", "מוצרים")}
                      </div>
                    </div>
                    <p style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.body, marginTop: "0.3rem", maxWidth: 620 }}>
                      מה שנוסף לקטלוג אחרון מופיע כאן ראשון. עוברים על הרשימה וממלאים מחיר רק למוצרים שרוצים לשנות — שדה שנשאר כפי שהוא לא נוגע בכלום.
                      מחיר שמוקלד כאן הוא סופי לקטלוג הזה{Number(c.discount_percent) > 0 ? " (ההנחה לא חלה עליו)" : ""}; מחיקת מחיר קיים מחזירה למחיר הרגיל.
                      השמירה בכפתור שבתחתית המסך.
                    </p>
                    {notRead}
                    {!c.show_prices && (
                      <p style={{ fontFamily: tokens.assistant, fontSize: "0.82rem", color: "#C0143C", marginTop: "0.3rem" }}>
                        ⚠ הקישור מוגדר בלי מחירים — המחירים ייראו ללקוח רק אם מדליקים ״להציג מחירים״.
                      </p>
                    )}
                    {ffBulk && (
                      <div role="group" aria-label="כלל מחיר לכל המוצרים" style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap", marginTop: "0.9rem", padding: "0.7rem 0.8rem", border: `1px solid ${tokens.border}`, borderRadius: 12, background: tokens.surface }}>
                        <span style={{ fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.88rem", color: tokens.text, whiteSpace: "nowrap" }}>כלל:</span>
                        <select
                          aria-label="על אילו מוצרים"
                          value={ruleOn}
                          onChange={(e) => setRuleScope(e.target.value)}
                          style={{ fontFamily: tokens.assistant, fontSize: "0.9rem", padding: "0.45rem 0.5rem", borderRadius: 8, border: `1px solid ${tokens.border}`, background: "#fff", color: tokens.text, minHeight: 44, maxWidth: "100%" }}
                        >
                          <option value="all">כל המוצרים ({num(members.length)})</option>
                          {memberCats.map(([name, n]) => (
                            <option key={name} value={name}>{name} ({num(n)})</option>
                          ))}
                        </select>
                        <select
                          aria-label="סוג הכלל"
                          value={ruleMode}
                          onChange={(e) => setRuleMode(e.target.value as RuleMode)}
                          style={{ fontFamily: tokens.assistant, fontSize: "0.9rem", padding: "0.45rem 0.5rem", borderRadius: 8, border: `1px solid ${tokens.border}`, background: "#fff", color: tokens.text, minHeight: 44, maxWidth: "100%" }}
                        >
                          <option value="discount">הנחה באחוזים מהמחיר הרגיל</option>
                          <option value="markup">תוספת באחוזים על המחיר הרגיל</option>
                          <option value="fixed">מחיר קבוע לכולם</option>
                        </select>
                        <input
                          dir="ltr"
                          inputMode="decimal"
                          aria-label="ערך הכלל"
                          placeholder={ruleMode === "fixed" ? "₪" : "%"}
                          value={ruleValue}
                          onChange={(e) => setRuleValue(e.target.value)}
                          // Out of the field: the keyboard of the phone covers the answer.
                          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); fillByRule(); } }}
                          style={{ width: 84, fontFamily: tokens.assistant, fontSize: "0.9rem", padding: "0.45rem 0.5rem", borderRadius: 8, border: `1px solid ${tokens.border}`, background: "#fff", color: tokens.text, minHeight: 44 }}
                        />
                        <button onClick={fillByRule} disabled={ruleWaits} style={{ ...miniBtn, background: tokens.accent, color: "#fff", border: "none", whiteSpace: "nowrap", opacity: ruleWaits ? 0.6 : 1 }}>
                          מילוי כל השדות לפי הכלל
                        </button>
                        {changedCount > 0 && (
                          <button onClick={clearFill} disabled={batchBusy} style={{ ...miniBtn, whiteSpace: "nowrap" }}>ניקוי המילוי</button>
                        )}
                        <span style={{ flexBasis: "100%", fontFamily: tokens.assistant, fontSize: "0.75rem", color: tokens.dim }}>
                          הכלל רק ממלא את השדות למטה מהמחיר הרגיל של כל מוצר — לכל המוצרים או לקטגוריה אחת, ואפשר להחיל כלל אחר על כל קטגוריה בתורה. מתקנים כל מחיר ביד אם צריך, ורק כפתור השמירה למטה שומר.
                        </span>
                      </div>
                    )}
                    {/* minmax(0, …): one long name made every row as wide as itself, wider than the phone. */}
                    <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: "0.45rem", marginTop: "0.9rem" }}>
                      {pricingOrder.map((m) => {
                        const changed = draftChanged(m);
                        return (
                          <div key={m.id} id={`price-${m.id}`} style={{ display: "flex", alignItems: "center", gap: "0.6rem", flexWrap: "wrap", border: `1px solid ${changed ? tokens.accent : m.col_price != null ? "#1A7A4D" : tokens.border}`, borderRadius: 10, padding: "0.45rem 0.6rem", background: "#fff" }}>
                            <div style={{ width: 40, height: 40, flexShrink: 0, borderRadius: 8, border: `1px solid ${tokens.border}`, overflow: "hidden", display: "flex", alignItems: "center", justifyContent: "center", background: "#fff" }}>
                              <ProductImage pictureLink={m.picture_link} name={m.name} width={480} rotation={m.rotation_override ?? 0} imgStyle={{ width: "100%", height: "100%", objectFit: "contain" }} placeholderStyle={tinyPhoto} />
                            </div>
                            <div style={{ flex: 1, minWidth: 140 }}>
                              <div style={{ display: "flex", alignItems: "center", gap: "0.4rem" }}>
                                <span style={{ minWidth: 0, fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{m.name}</span>
                                {goneBadge(m)}
                              </div>
                              <div style={{ fontFamily: tokens.assistant, fontSize: "0.75rem", color: tokens.dim }}>
                                מחיר רגיל: {ils(m.glob_price ?? m.price)}
                                {Number(c.discount_percent) > 0 && m.col_price == null ? ` · בקישור אחרי הנחה: ${ils(effectivePrice(m))}` : ""}
                                {m.col_price != null ? " · יש מחיר מותאם" : ""}
                              </div>
                            </div>
                            <label style={{ display: "flex", alignItems: "center", gap: "0.35rem" }}>
                              <span style={{ fontFamily: tokens.assistant, fontSize: "0.8rem", color: tokens.body }}>מחיר בקטלוג:</span>
                              <input
                                dir="ltr"
                                inputMode="decimal"
                                aria-label={`מחיר בקטלוג ל${m.name}`}
                                aria-invalid={badPrice === m.id}
                                placeholder="רגיל"
                                value={draftFor(m)}
                                onChange={(e) => { const typed = e.target.value; setPriceDrafts((d) => ({ ...d, [m.id]: typed })); if (badPrice === m.id) setBadPrice(null); }}
                                onKeyDown={(e) => {
                                  // Enter = down to the next product's field (Shift+Enter =
                                  // up), text selected so the next number just overwrites.
                                  // The owner prices a list from the keyboard; reaching for
                                  // the mouse between every two products was the complaint.
                                  // Enter never saves here — the save is the one button below.
                                  if (e.key !== "Enter") return;
                                  e.preventDefault();
                                  const fields = Array.from(document.querySelectorAll<HTMLInputElement>("input[data-price-field]"));
                                  const i = fields.indexOf(e.currentTarget);
                                  const next = fields[i + (e.shiftKey ? -1 : 1)];
                                  if (!next) return;
                                  next.focus();
                                  next.select();
                                  next.scrollIntoView({ block: "center" });
                                }}
                                data-price-field=""
                                style={{ width: 84, minHeight: 44, fontFamily: tokens.assistant, fontSize: "0.9rem", padding: "0.45rem 0.5rem", borderRadius: 8, border: badPrice === m.id ? "2px solid #C0143C" : `1px solid ${changed ? tokens.accent : tokens.border}`, background: tokens.surface, color: tokens.text }}
                              />
                            </label>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {openId === c.id && !pricingMode && (
                  <div
                    id={`col-editor-${c.id}`}
                    role="group"
                    aria-label={`עריכת המוצרים בקטלוג ${c.name}`}
                    style={{ borderTop: `1px solid ${tokens.border}`, marginTop: "0.9rem", paddingTop: "0.9rem" }}
                  >
                    {/* What is in the list stands above the shop. Under it, it was
                        reached after 28 loads and 111,000 pixels, and the undo
                        with it. The rows only when he asks for them, in a box of
                        their own height: the shop stays right below. */}
                    <div style={{ display: "flex", alignItems: "center", gap: "0.6rem", flexWrap: "wrap" }}>
                      <span style={{ fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.95rem", color: tokens.text }}>
                        בקטלוג ({unknown ? "…" : num(members.length)})
                      </span>
                      {members.length > 0 && (
                        <>
                          <button onClick={() => setListOpen((o) => !o)} aria-expanded={listOpen} style={miniBtn}>{listOpen ? "הסתרת הרשימה" : "הצגת הרשימה"}</button>
                          <button onClick={openPricing} style={miniBtn}>₪ שינוי מחירים לכולם</button>
                        </>
                      )}
                    </div>
                    {membersErr ? notRead : unknown ? (
                      <p role="status" style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.dim, marginTop: "0.5rem" }}>טוען…</p>
                    ) : members.length === 0 ? (
                      <p style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.dim, marginTop: "0.5rem" }}>אין עדיין מוצרים — מחפשים למטה ומוסיפים.</p>
                    ) : null}
                    {listOpen && members.length > 0 && (
                      <div onClickCapture={rowGuard.onClickCapture} style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 270px), 1fr))", gap: "0.5rem", marginTop: "0.6rem", maxHeight: "60vh", overflowY: "auto", padding: "0.5rem", border: `1px solid ${tokens.border}`, borderRadius: 12, background: tokens.surface }}>
                        {members.map((p) => (
                          <div key={p.id} style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap", minWidth: 0, border: `1px solid ${p.col_price != null ? "#1A7A4D" : tokens.border}`, borderRadius: 10, padding: "0.35rem 0.5rem", background: "#fff" }}>
                            <div style={{ width: 36, height: 36, flexShrink: 0, borderRadius: 8, border: `1px solid ${tokens.border}`, overflow: "hidden", display: "flex", alignItems: "center", justifyContent: "center", background: "#fff" }}>
                              <ProductImage pictureLink={p.picture_link} name={p.name} width={480} rotation={p.rotation_override ?? 0} imgStyle={{ width: "100%", height: "100%", objectFit: "contain" }} placeholderStyle={tinyPhoto} />
                            </div>
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div title={p.name} style={{ fontFamily: tokens.assistant, fontSize: "0.8rem", color: tokens.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.name}</div>
                              {priceEditId !== `row:${p.id}` && priceLine(p)} {goneBadge(p)}
                            </div>
                            {priceEditId !== `row:${p.id}` && (
                              <button onClick={() => startPriceEdit(p, "row")} aria-label={`שינוי מחיר ל${p.name} בקטלוג`} title="שינוי מחיר בקטלוג הזה" style={{ ...miniBtn, minWidth: 44, padding: "0.25rem" }}>₪</button>
                            )}
                            <button onClick={() => removeProduct(p)} disabled={moving.has(`${c.id}:${p.id}`)} aria-label={`הסרת ${p.name} מהקטלוג`} style={{ ...miniBtn, minWidth: 44, padding: "0.25rem", color: "#C0143C" }}>{moving.has(`${c.id}:${p.id}`) ? "…" : "✕"}</button>
                            {priceEditId === `row:${p.id}` && <div style={{ flexBasis: "100%", minWidth: 0 }}>{priceEditor(p)}</div>}
                          </div>
                        ))}
                      </div>
                    )}

                    {/* The whole catalogue, shown immediately — same grid,
                        categories, search and infinite scroll the customer
                        sees. Cards already in this collection are outlined and
                        offer הסרה instead of הוספה. */}
                    {/* No stickyTop override. It used to be 0, which pinned the
                        search box and the category chips to the very top of the
                        viewport — underneath the site header, which is fixed,
                        opaque and z-50 against the browser's z-40. The moment
                        the manager scrolled, the only way to find one product
                        among 962 was covered and stopped taking clicks. The
                        component's default already offsets by the real header
                        height. */}
                    <AdminProductBrowser
                      searchLabel="הוספת מוצר: שם או קוד"
                      highlight={(p) => membersById.has(p.id)}
                      renderBulk={ffBulk ? (f) => {
                        // Everything the filter matches — the number is the
                        // database count, not the pages scrolled so far.
                        const scope = f.query.trim() ? "מהחיפוש" : f.category !== "all" ? `מ״${f.category}״` : "";
                        const disabled = !!bulkBusy || f.busy || membersBusy || unknown;
                        return (
                          <div style={{ display: "flex", alignItems: "center", gap: "0.6rem", flexWrap: "wrap" }}>
                            <button
                              onClick={() => addAllShown(f)}
                              disabled={disabled}
                              aria-label="הוספת כל המוצרים המוצגים לקטלוג"
                              style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "0.88rem", color: "#fff", background: "#1A7A4D", border: "none", padding: "0.6rem 1.1rem", borderRadius: 999, cursor: disabled ? "default" : "pointer", opacity: disabled ? 0.6 : 1, minHeight: 44 }}
                            >
                              {bulkBusy ?? (f.total === 1 ? "+ הוספת המוצר שנמצא" : `+ הוספת כל ${num(f.total)} המוצרים ${scope}`.trim())}
                            </button>
                            {lastBulk && lastBulk.collectionId === c.id && !bulkBusy && (
                              <button onClick={undoBulkAdd} style={{ ...miniBtn, color: "#C0143C" }}>
                                ↩ ביטול — הסרת {lastBulk.ids.length === 1 ? "המוצר שנוסף" : `${num(lastBulk.ids.length)} המוצרים שנוספו`} עכשיו
                              </button>
                            )}
                            <span style={{ fontFamily: tokens.assistant, fontSize: "0.78rem", color: tokens.dim }}>
                              {f.query.trim() || f.category !== "all" ? "רק מה שמסונן כרגע. " : ""}מה שכבר בקטלוג לא משתנה.
                            </span>
                          </div>
                        );
                      } : undefined}
                      renderAction={(p) => {
                        const mem = membersById.get(p.id), onWay = moving.has(`${c.id}:${p.id}`), editing = priceEditId === `card:${p.id}`;
                        // In the collection: the price this link will show,
                        // a way to change it, and a way out.
                        return (
                          <CardActions state={editing ? "edit" : mem ? "in" : "out"}>
                            {!mem ? (
                              <button
                                onClick={() => addProduct(p)}
                                disabled={onWay || unknown}
                                style={{ width: "100%", minHeight: 44, fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.85rem", cursor: onWay || unknown ? "default" : "pointer", border: "none", padding: "0.55rem 0.9rem", borderRadius: 12, color: "#fff", background: "#1A7A4D", opacity: onWay || unknown ? 0.6 : 1 }}
                              >
                                {onWay ? "מוסיף…" : "+ הוספה לקטלוג"}
                              </button>
                            ) : editing ? priceEditor(mem) : (
                              <>
                                {priceLine(mem)}
                                <div style={{ display: "flex", gap: "0.35rem" }}>
                                  {/* It takes what the short word beside it leaves: in two equal halves it stood in three lines on a phone of 360 px. */}
                                  <button
                                    onClick={() => startPriceEdit(mem, "card")}
                                    style={{ flex: 1, fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.8rem", cursor: "pointer", border: `1px solid ${tokens.border}`, padding: "0.5rem 0.3rem", borderRadius: 12, color: tokens.text, background: "#fff", minHeight: 44 }}
                                  >
                                    ₪ שינוי מחיר
                                  </button>
                                  <button
                                    onClick={() => removeProduct(p)}
                                    disabled={onWay}
                                    aria-label={`הסרת ${p.name} מהקטלוג`}
                                    style={{ flexShrink: 0, minWidth: 44, fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.8rem", cursor: onWay ? "default" : "pointer", border: "none", padding: "0.5rem 0.4rem", borderRadius: 12, color: "#fff", background: "#C0143C", minHeight: 44, opacity: onWay ? 0.6 : 1 }}
                                  >
                                    {onWay ? "מסיר…" : "הסרה"}
                                  </button>
                                </div>
                              </>
                            )}
                          </CardActions>
                        );
                      }}
                    />

                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </main>

      {/* The owner asked for the Excel button at the TOP-LEFT of the screen.
          On wide screens the centered 1100px layout leaves an empty left
          gutter, so the button floats there — fixed under the header, always
          in view while the editor is open. Below 1240px the gutter vanishes
          and a floating button would cover the sticky search bar's edge, so
          the bottom-bar and card-header copies carry it instead. */}
      {openCollectionRow && wideScreen && members.length > 0 && (
        <div style={{ position: "fixed", top: "calc(var(--kt-header-h, 96px) + 12px)", left: 12, zIndex: 45 }}>
          {excelButton()}
        </div>
      )}

      {/* The fixed bar sits over whatever is at the bottom of the viewport, and
          at the bottom of the DOCUMENT that is the footer — so while a
          collection was open the bar covered the phone number and the copyright
          and they could not be reached at all. main's own 9rem reserve does not
          help here because the footer comes after main. Reserve the same room
          under the footer for exactly as long as the bar exists. */}
      <div style={{ paddingBottom: openId ? "12rem" : 0 }}>
        <SiteFooter />
      </div>
    </>
  );
}

/** Any other percentage. What is typed here is not in force until "החלה" is pressed, so the button is green as long as the
 *  two are not the same. It starts anew with the number that was saved (the key): it does not go on showing 15 beside 20%. */
function OtherDiscount({ name, now, onTake }: { name: string; now: number; onTake: (pct: number) => void }) {
  const [raw, setRaw] = useState(now ? String(now) : "");
  // Do NOT strip characters before parsing: stripping the minus is what turned
  // "-15" into a 15% discount. Take the value as typed and let setDiscount
  // refuse it. Empty = no discount.
  const typed = raw.trim().replace(/\s*%$/, "").replace("٫", ".").replace(",", ".");
  const waiting = Number(typed) !== now;
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: "0.35rem" }}>
      <label style={{ display: "inline-flex", alignItems: "center", gap: "0.35rem" }}>
        <span style={{ fontFamily: tokens.assistant, fontSize: "0.8rem", color: tokens.dim }}>אחר:</span>
        <input
          aria-label={`אחוז הנחה מותאם לקטלוג ${name}`}
          value={raw}
          onChange={(e) => setRaw(e.target.value)}
          // Out of the field: the keyboard of the phone covers the answer.
          onKeyDown={(e) => { if (e.key === "Enter") { e.currentTarget.blur(); onTake(Number(typed)); } }}
          dir="ltr"
          inputMode="decimal"
          placeholder="%"
          style={{ width: 62, minHeight: 44, fontFamily: tokens.assistant, fontSize: "0.85rem", padding: "0.3rem 0.5rem", borderRadius: 8, border: `1px solid ${tokens.border}`, background: tokens.surface, color: tokens.text }}
        />
      </label>
      <button onClick={() => onTake(Number(typed))} disabled={!waiting} style={{ ...miniBtn, ...(waiting ? { background: "#1A7A4D", color: "#fff", border: "1px solid transparent" } : { color: tokens.dim, cursor: "default" }) }}>החלה</button>
    </span>
  );
}

/** The buttons of one product. "+ הוספה" turns into "שינוי מחיר" and "הסרה" right under the finger, and back: they are not for the second half of the same tap. */
function CardActions({ state, children }: { state: string; children: ReactNode }) {
  const guard = useTapGuard(state);
  return <div onClickCapture={guard.onClickCapture} style={{ marginTop: "auto", display: "grid", gap: "0.35rem", minWidth: 0 }}>{children}</div>;
}

const miniBtn: React.CSSProperties = {
  fontFamily: tokens.rubik,
  fontWeight: 700,
  fontSize: "0.82rem",
  color: tokens.text,
  background: "#fff",
  border: `1px solid ${tokens.border}`,
  padding: "0.45rem 0.8rem",
  minHeight: 44,
  borderRadius: 999,
  cursor: "pointer",
};
/** "אין תמונה" in a frame of 40 pixels. */
const tinyPhoto: React.CSSProperties = { fontSize: "0.6rem", gap: 0 };
/** As big as a finger, in the same place as before. */
const crumbLink: React.CSSProperties = { color: tokens.accent, textDecoration: "none", display: "inline-block", padding: "0.8rem 0.6rem", margin: "-0.8rem -0.6rem" };
