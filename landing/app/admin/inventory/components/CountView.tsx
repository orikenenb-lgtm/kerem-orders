"use client";

// The counting loop: סרוק → הזן כמות → שמור והמשך.
//
// Server first: success is shown only after inv_save_line answers. Before the
// call the value is written to localStorage (a "pending entry") and removed
// only once the server confirmed it, so a dropped connection, a refresh or a
// closed tab never loses a typed number.

import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useAuth } from "../../../../lib/auth";
import { tokens } from "../../../../lib/ui";
import { featureFlags } from "../../../../lib/featureFlags";
import {
  codeMatchesProduct, countedHe, groupByCategory, IMPLAUSIBLE_YES, implausibleText, isImplausibleCount, lineCategory, loadPending, normalizeCode, NOT_VERIFIED_TEXT, nowMs, VERIFIED_TEXT, parseCount, putPending, removePending, resolveTotal, rpcErrorText,
  WEDGE_MIN_LEN, withBaseline, withSavedLine, type PendingEntry,
} from "../../../../lib/inventory";
import { captureBaseline, fetchLines, fetchProduct, lookup, openCount, reopenCount, saveLine, search, SEARCH_MAX, similar, type Count, type Line, type Product } from "./api";
import ItemCard, { CategoryTag, ProductCategory, type SaveMode } from "./ItemCard";
import Said from "./Said";
import Scanner from "./Scanner";
import WedgeInput, { keysOver, QTY_MISSED, SCAN_MISSED, scannerQuiet, useQtyBurstGuard, type WedgeHandle } from "./WedgeInput";
import { bigBtn, card, field, labelStyle, msgStyle, note, secondaryBtn, summaryRow, WARN } from "./styles";

const ffFast = featureFlags.ff_staff_fast;
// Only a manager changes an item, so the form is not a part of the page. For him it comes a moment after it.
const loadItemEdit = () => import("./ItemEdit");
const ItemEdit = lazy(loadItemEdit);
const FORM_MISSING = "הטופס לא נטען. בדקו את החיבור ונסו שוב.";
const FORM_OPEN = "בטופס ״עריכת פריט״ יש שינוי שלא הושלם. שלחו אותו או לחצו ״סגירה״, ואז נסו שוב.";
/** `total` = an item was saved: also say how many were counted so far. */
type Msg = { ok: boolean; text: string; total?: boolean; retry?: () => void; retryLabel?: string; lineId?: string } | null;
type Verify = { lineId: string; state: "pending" | "ok" | "no" } | null;
/** `gone` = somebody deleted the item from the count meanwhile. */
type Conflict = { entry: PendingEntry; theirs: number | null; version: number | null; entered: number; addMode: boolean; gone: boolean };

const store = (): Storage | null => {
  try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; }
};

export default function CountView({ count, lines, simulation, onLinesChanged, onConfirmed, initialProductId, initialScan = null, hello = null, onArrived, canReopen = false, onNewCount, canWrite = true, canManage = true, showCost = false }: {
  count: Count;
  lines: Line[];
  simulation: boolean;
  /** The parent refetches lines (and keeps them) — returns the fresh list. */
  onLinesChanged: (fresh?: Line[]) => Promise<Line[] | null>;
  /** The server confirmed this change of the lines (it is shown before the list is read again). */
  onConfirmed: (change: (all: Line[]) => Line[]) => void;
  initialProductId: string | null;
  /** A code to scan on arrival (a scan in another screen, or in a count that was approved). Beside a product: the code he scanned for it. */
  initialScan?: string | null;
  /** What to say on arrival. */
  hello?: { ok: boolean; text: string } | null;
  /** The two above were used: a refresh of the page does not do them again. */
  onArrived?: () => void;
  /** He may open a finished count again (staff.approve), and this one can be. */
  canReopen?: boolean;
  /** Go on in another count beside this one (it is still being sent / cannot be reopened): with this item, and say so. */
  onNewCount?: (countId: string, next: { scan?: string; product?: string }, said: { ok: boolean; text: string }) => void;
  /** staff.count — scan, save, delete. Without it the view is read-only. */
  canWrite?: boolean;
  /** staff.manage — "עריכת פריט" (name / barcode / price / photo). */
  canManage?: boolean;
  /** staff.cost — cost price on the item card. */
  showCost?: boolean;
}) {
  const countId = count.id;
  const me = useAuth().session?.user.id;
  const draft = count.status === "draft";
  const recountOpen = count.status === "needs_attention";
  // Scanning is possible in every state: a finished count is reopened, one still being sent is continued in a new count.
  const canCount = canWrite && count.status !== "cancelled";

  const [msg, setMsg] = useState<Msg>(hello);
  const [verify, setVerify] = useState<Verify>(null);
  /** Something is being looked for: also the item that he comes with. A scan meanwhile is refused aloud, not opened under it. */
  const [busy, setBusy] = useState(!!initialProductId && canWrite);
  const [notFound, setNotFound] = useState<{ ok: false; code: string } | null>(null);
  const [choices, setChoices] = useState<{ code: string; items: Product[] } | null>(null);
  /** Suggestions for a scanned code that matched nothing (a small typo). */
  const [similarFor, setSimilarFor] = useState<{ code: string; items: Product[] } | null>(null);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Product[] | null>(null);
  /** `line` = as it was when the card was opened: what he reads, what he adds to and the version he saves over belong together. A newer one is for the server to refuse. */
  const [item, setItem] = useState<{ product: Product; code: string | null; line: Line | null } | null>(null);
  const [qty, setQty] = useState("");
  const [mode, setMode] = useState<SaveMode | null>(null);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  /** A code fixed from the scan banner: pre-fills "עריכת פריט". */
  const [editPrefill, setEditPrefill] = useState<{ barcode?: string; sku?: string } | null>(null);
  const [editing, setEditing] = useState(false);
  /** Something was saved in the form that is open. */
  const formSaved = useRef(false);
  /** Goes up when the open item was read again after the form. */
  const [fresh, setFresh] = useState(0);
  const [camera, setCamera] = useState(false);
  const [pending, setPending] = useState<PendingEntry[]>(() => loadPending(store(), countId));

  const wedgeRef = useRef<WedgeHandle | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);

  useEffect(() => {
    if (!canManage) return;
    const t = setTimeout(() => { loadItemEdit().catch(() => undefined); }, 1_500);
    return () => clearTimeout(t);
  }, [canManage]);
  const itemNow = useRef(item);
  useEffect(() => { itemNow.current = item; });
  /** The form opens when its code is here. When that does not come, the item stays open with the number he typed. */
  const [formComing, setFormComing] = useState(false);
  const openEdit = async (prefill: { barcode?: string; sku?: string } | null) => {
    if (editing && !prefill) return; // it is open, with what he typed
    setFormComing(true);
    const here = await loadItemEdit().then(() => true, () => false);
    if (!mountedRef.current) return;
    setFormComing(false);
    if (itemNow.current !== item) return;
    if (!here) { setMsg({ ok: false, text: FORM_MISSING }); return; }
    setMsg((m) => (m?.text === FORM_MISSING ? null : m));
    formSaved.current = false;
    setEditPrefill(prefill); setEditing(true);
  };
  const closeEdit = () => {
    setEditing(false); setEditPrefill(null);
    setMsg((m) => (m?.text === FORM_OPEN ? null : m));
    // The card shows what he has just saved: name, code, price, description, photo.
    const id = item?.product.product_id;
    if (id && formSaved.current) void fetchProduct(id).then((p) => {
      if (!p || !mountedRef.current) return;
      setItem((it) => (it?.product.product_id === id ? { ...it, product: p } : it));
      setFresh((n) => n + 1);
    });
  };

  const byProduct = useMemo(() => new Map(lines.map((l) => [l.product_id, l])), [lines]);
  /** For a card that opens when an answer comes: the lines as they are then, not as they were when he scanned. */
  const linesNow = useRef(byProduct);
  useEffect(() => { linesNow.current = byProduct; });
  const existing = item?.line ?? null;
  // A line already processed by a sync is counted again from scratch (replace only):
  // "add" would add to a stale quantity and erase sales made since.
  const RECOUNT_STATUSES = ["done", "no_change", "skipped", "failed", "changed"];
  const isRecountLine = (l: Line | null) => !!l && ((recountOpen && l.sync_status === "changed") || (draft && RECOUNT_STATUSES.includes(l.sync_status)));
  const isRecount = isRecountLine(existing);

  const refreshPending = () => setPending(loadPending(store(), countId));
  /** Saves a number that waits on this phone (attemptSave below, as it is when the button is pressed). */
  const saveWaiting = useRef<(e: PendingEntry) => void>(() => {});
  /** The same for the open item. */
  const saveNow = useRef<(sure?: number) => void>(() => {});
  const focusScan = () => { setTimeout(() => wedgeRef.current?.focus(), 0); };

  const closeItem = () => {
    setItem(null); setQty(""); setMode(null); setEditing(false); setConflict(null);
  };

  const openItem = (product: Product, code: string | null) => {
    const line = linesNow.current.get(product.product_id) ?? null;
    if (!draft) {
      if (!(recountOpen && line && line.sync_status === "changed")) {
        setMsg({ ok: false, text: "הספירה כבר אושרה. אפשר לספור מחדש רק פריטים שמסומנים ״ספור מחדש״ בסיכום." });
        return;
      }
    }
    // A line being sent right now (or in an unknown state) cannot be touched; sent ones can be recounted.
    if (draft && line && !["pending", "changed", "failed", "done", "no_change", "skipped"].includes(line.sync_status)) {
      setMsg({ ok: false, text: "הפריט הזה נשלח עכשיו לרווחית. אפשר לספור אותו שוב כמה שניות אחרי שהעדכון מסתיים." });
      return;
    }
    // A number of this item still waits on this phone: a second one would take its place without a word. First that one is saved; then the item is "already counted".
    const waits = loadPending(store(), countId).find((e) => e.productId === product.product_id);
    if (waits) {
      setMsg({ ok: false, text: `ל״${product.name}״ מחכה במכשיר הכמות ${waits.qty.toLocaleString("he-IL")}, שעוד לא נשמרה בשרת. קודם שומרים אותה, ואז סורקים שוב.`, retry: () => saveWaiting.current(waits), retryLabel: "נסו שוב" });
      return;
    }
    setChoices(null); setNotFound(null); setSimilarFor(null); setResults(null); setConflict(null); setEditing(false); setEditPrefill(null);
    setItem({ product, code, line });
    wedgeRef.current?.clear(); // a quantity that he typed before the item was open would stand in front of the next code
    setQty("");
    setMode(line && !isRecountLine(line) ? null : "replace");
  };

  // Recount opened from the review screen ("ספור מחדש").
  useEffect(() => {
    if (!initialProductId || !canWrite) return;
    let live = true;
    void fetchProduct(initialProductId).then(async (p) => {
      await keysOver();
      if (!live) return;
      setBusy(false);
      if (p) openItem(p, initialScan);
      else setMsg({ ok: false, text: "לא הצלחנו לטעון את הפריט. סרקו אותו." });
      onArrived?.();
    });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialProductId]);

  // ---- keep counting in ANY state -------------------------------------------
  //  Looking for an item changes nothing. Only when he counts it, by a scan or by choosing it from a list:
  //  * finished count (nothing waiting for Rivhit): reopen the SAME count and open the item in it
  //  * count still being sent / not reopenable: start a NEW count beside it
  //    (the old one keeps updating in the background) and open the item there
  const waiting = lines.some((l) => ["pending", "in_progress", "sent", "unknown"].includes(l.sync_status));
  const reopens = canReopen && ["done", "needs_attention"].includes(count.status) && !waiting;
  const pendingRef = useRef<{ product: Product; code: string | null } | null>(null);
  /** This count is a draft again: the item opens as soon as the screen knows it (the effect below). */
  const openHere = async (product: Product, code: string | null) => {
    pendingRef.current = { product, code };
    await onLinesChanged();
    await keysOver(); // the effect below waits for them too
    for (let i = 0; i < 20 && pendingRef.current && mountedRef.current; i++) await new Promise((ok) => setTimeout(ok, 50));
    // The count did not come, or only its lines: he hears it, and the item is not lost.
    if (pendingRef.current && mountedRef.current) setMsg({ ok: false, text: rpcErrorText({ kind: "network" }), retry: () => void openHere(product, code) });
  };
  const msgNow = useRef(msg);
  useEffect(() => { msgNow.current = msg; });
  /** What was done for him (saved, opened again, a new count), and that another box he scanned meanwhile was not taken, whichever comes first. */
  const tell = (text: string) => (msgNow.current?.text.includes(SCAN_MISSED) ? { ok: false, text: `${text} ${SCAN_MISSED}` } : { ok: true, text });
  const missedToo = (m: Msg): Msg => (m?.text.includes(SCAN_MISSED) ? { ...m } : { ok: false, text: m?.ok && !m.total ? `${m.text} ${SCAN_MISSED}` : SCAN_MISSED });
  const continueWith = async (product: Product, code: string | null) => {
    if (!canWrite) return;
    setBusy(true);
    setMsg((m) => (m?.text.includes(SCAN_MISSED) ? m : null));
    try {
      if (reopens) {
        const r = await reopenCount(count.id, count.version);
        if (!mountedRef.current) return;
        if (r.ok) {
          setMsg(tell("הספירה נפתחה מחדש להמשך — פריטים שכבר נשלחו לרווחית לא ישתנו."));
          await openHere(product, code);
          return;
        }
        if (!["active_exists", "not_reopenable", "conflict"].includes(r.err.kind)) { setMsg({ ok: false, text: rpcErrorText(r.err) }); return; }
      }
      const o = await openCount(count.storage_id, count.storage_name, null);
      if (!mountedRef.current) return;
      const next = { product: product.product_id, ...(code === null ? {} : { scan: code }) };
      if (o.ok) onNewCount?.(o.data, next, tell("נפתחה ספירה חדשה. הספירה הקודמת שמורה ולא השתנתה."));
      else if (o.err.kind === "active_exists" && o.err.countId === count.id) await openHere(product, code); // somebody has opened this very count again meanwhile
      else if (o.err.kind === "active_exists") onNewCount?.(o.err.countId, next, tell("ממשיכים בספירה הפתוחה. הספירה הקודמת שמורה ולא השתנתה."));
      else setMsg({ ok: false, text: rpcErrorText(o.err) });
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };
  useEffect(() => {
    const p = pendingRef.current;
    if (!draft || !p) return;
    let live = true;
    void keysOver().then(() => {
      if (!live || pendingRef.current !== p) return;
      pendingRef.current = null;
      openItem(p.product, p.code);
    });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);

  const unsaved = () => setMsg({ ok: false, text: conflict
    ? `קודם בחרו מה לעשות עם ״${conflict.entry.name}״, ואז סרקו שוב.`
    : `יש כמות שלא נשמרה ל״${item?.product.name}״. שמרו אותה או לחצו ״ביטול״, ואז סרקו שוב.` });
  /** The form of the open item holds a change that was not sent. Whatever closes the item would throw it away. */
  const formUnsent = () => {
    if (!editing || !document.querySelector("[data-unsent]")) return false;
    setMsg({ ok: false, text: FORM_OPEN });
    return true;
  };
  /** An item chosen from a list. */
  const pick = (product: Product, code: string | null) => {
    if (saving || busy) return;
    if (item && qty.trim()) { unsaved(); return; }
    if (formUnsent()) return;
    if (draft) openItem(product, code);
    else void continueWith(product, code);
  };

  /** Scanned while a number was being saved: looked for as soon as that is over. */
  const nextScan = useRef<string | null>(null);
  /** ...unless that number was not saved, and its item still stands in the way: then he has to know that he scans it again. */
  const scanLost = (inTheWay = !!item) => {
    if (!nextScan.current || !inTheWay) return "";
    nextScan.current = null;
    return "הסריקה הבאה לא נקלטה: אחרי השמירה סרקו אותה שוב.";
  };
  /** What was scanned last, and is perhaps still being looked for. */
  const lookingFor = useRef(initialScan ?? "");
  /** The last search: the answer to an older one is nobody's, and does not say that the last one is over. */
  const searchNo = useRef(0);

  /** `typed` overrides the quantity state when the caller knows it better
   *  (a scanner burst just removed itself from the quantity field).
   *  `keepMsg`: "נשמר" of the item before it stays on the screen.
   *  `byCamera`: he has no scanner that types. */
  const handleCode = async (raw: string, typed: string = qty, keepMsg = false, byCamera = false) => {
    if (saving && ffFast) { nextScan.current = raw; setMsg(null); }
    // The next box before this one has opened: without a word his number for it would go to this one. The same code again is only a second read, and a few digits are a quantity typed too early.
    if (busy && !saving && raw.trim().length >= WEDGE_MIN_LEN && raw.trim() !== lookingFor.current) setMsg(missedToo);
    if (saving || busy) return;
    if (item && typed.trim()) { unsaved(); return; }
    if (formUnsent()) return;
    const norm = normalizeCode(raw);
    if (!norm.ok) { setMsg({ ok: false, text: norm.error }); return; }
    const code = norm.code;
    lookingFor.current = raw.trim();
    setBusy(true);
    if (!keepMsg) setMsg(null);
    setNotFound(null); setSimilarFor(null); setChoices(null); setResults(null);
    const r = await lookup(code);
    await keysOver();
    if (!mountedRef.current) return;
    setBusy(false);
    if (!r.ok) {
      setMsg({ ok: false, text: rpcErrorText(r.err), retry: () => void handleCode(code), retryLabel: "נסו שוב" });
      return;
    }
    if (r.data.length === 0) {
      closeItem();
      setNotFound({ ok: false, code });
      // A small typo in the code: offer the close matches (never opened automatically).
      void similar(code).then((items) => {
        if (mountedRef.current && items.length) setSimilarFor({ code, items });
      });
      // The next scan is typed into its own field. With the camera he goes on with the name.
      if (byCamera) setTimeout(() => searchRef.current?.focus(), 0); else focusScan();
      return;
    }
    if (r.data.length > 1) {
      closeItem();
      setChoices({ code, items: r.data });
      return;
    }
    if (!draft) { await continueWith(r.data[0], code); return; }
    // In one go: a key between the answer and the focus of the open item would stay in the scan field, and the rest of a second read would be its quantity.
    flushSync(() => openItem(r.data[0], code));
  };

  /** From the scanner. The camera is not needed any more. */
  const onScan = (code: string) => { setCamera(false); void handleCode(code); };

  const runSearch = async (override?: string) => {
    const term = (override ?? q).trim();
    if (term.length < 2) { setMsg({ ok: false, text: "הקלידו לפחות 2 תווים לחיפוש." }); return; }
    if (busy && lookingFor.current) return; // the item that he scanned opens in a moment
    lookingFor.current = ""; // a scan during the search is not a second read of the one before
    const no = ++searchNo.current;
    setBusy(true); setMsg(null);
    const r = await search(term);
    if (!mountedRef.current || no !== searchNo.current) return;
    setBusy(false);
    if (!r.ok) { setMsg({ ok: false, text: rpcErrorText(r.err), retry: () => void runSearch(term), retryLabel: "נסו שוב" }); return; }
    setResults(r.data);
  };

  const onMissed = () => { setCamera(false); setMsg({ ok: false, text: SCAN_MISSED }); };
  const onSearchKey = useQtyBurstGuard({
    getValue: () => searchRef.current?.value ?? q, setValue: setQ, onBurst: onScan, onMissed, onEnter: () => void runSearch(),
  });

  useEffect(() => {
    if (initialProductId) return; // above, when it is here
    if (initialScan && canCount) void handleCode(initialScan, "", true);
    if (initialScan || hello) onArrived?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialScan]);

  useEffect(() => {
    const code = nextScan.current;
    if (saving || !code) return;
    nextScan.current = null;
    void handleCode(code, qty, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saving]);

  /** One save attempt for an entry already written to localStorage. */
  const attemptSave = async (entry: PendingEntry, ctx: { entered: number; addMode: boolean }) => {
    setSaving(true);
    setMsg(null);
    const r = await saveLine(entry.countId, entry.productId, entry.qty, entry.expectedVersion, entry.code);
    // Also when he has gone to the list or the summary meanwhile: it is saved, and does not wait on this phone any more.
    if (r.ok) removePending(store(), entry.countId, entry.productId, entry.at);
    // Whatever the answer is: a scan that is arriving right now is not cut in two. After a failed save its end would land in the open quantity field.
    if (ffFast || !r.ok) await scannerQuiet();
    // The answer holds the line as it is saved now. The next scan does not wait for the whole list.
    if (r.ok && ffFast) onConfirmed((all) => withSavedLine(all, entry, r.data));
    if (!mountedRef.current) return;
    if (r.ok) {
      refreshPending();
      const saved = r.data;
      if (ffFast) {
        void onLinesChanged();
      } else {
        await onLinesChanged();
        if (!mountedRef.current) return;
      }
      const lineId = saved.line_id;
      // In one go, from the quiet moment to the open scan field: a code that begins now arrives there as a whole.
      flushSync(() => {
        setSaving(false);
        setConflict(null);
        if (item && item.product.product_id === entry.productId) closeItem();
        setMsg({ ...tell(`נשמר: ${entry.name} — ${saved.counted_qty.toLocaleString("he-IL")} יח׳.`), lineId, total: true });
      });
      wedgeRef.current?.focus();
      // R3: read Rivhit's own quantity for this line. Non-blocking: the save
      // above is already confirmed; a failure here only means the approval
      // will check it (and ask for a recount if needed).
      setVerify({ lineId, state: "pending" });
      void captureBaseline(lineId, saved.version).then((b) => {
        const qty = b.ok ? b.data?.rivhit_baseline_qty ?? null : null;
        // Also when he is already looking at the summary.
        if (ffFast && b.ok && qty !== null) onConfirmed((all) => withBaseline(all, lineId, saved.version, qty, b.data.rivhit_baseline_at ?? null));
        if (!mountedRef.current) return;
        setVerify((v) => (v && v.lineId === lineId ? { lineId, state: qty !== null ? "ok" : "no" } : v));
        if (b.ok && !ffFast) void onLinesChanged();
      });
      return;
    }
    const err = r.err;
    if (err.kind === "network") {
      setSaving(false);
      refreshPending();
      const what = item ? "השמירה" : `השמירה של ״${entry.name}״`; // one that waited: the next item may be open by now
      setMsg({ ok: false, text: `${what} נכשלה — הערך נשמר במכשיר. ${scanLost()}`.trim(), retry: () => void attemptSave(entry, ctx), retryLabel: "נסו שוב" });
      return;
    }
    if (err.kind === "conflict") {
      let theirs = err.qty;
      let version = err.version;
      let other = false;
      let gone = false;
      if (theirs === null) {
        const fl = await fetchLines(entry.countId);
        if (!mountedRef.current) return;
        const l = fl.ok ? fl.data.find((x) => x.product_id === entry.productId) : undefined;
        if (l) { theirs = l.counted_qty; version = l.version; }
        gone = fl.ok && !l;
        if (fl.ok) void onLinesChanged(fl.data);
      } else {
        void onLinesChanged();
      }
      // Our own earlier attempt was committed and only its answer was lost
      // (same quantity, exactly one version later): that is a success, not a
      // conflict — never offer to add the same quantity a second time.
      // It happens at the first press too: the browser itself sends a request again when the line broke before the answer.
      if (theirs === entry.qty && version === (entry.expectedVersion ?? 0) + 1) {
        const fl = await fetchLines(entry.countId);
        if (!mountedRef.current) return;
        if (fl.ok) void onLinesChanged(fl.data);
        const l = fl.ok ? fl.data.find((x) => x.product_id === entry.productId) : undefined;
        // Unless another person counted that number: his pieces may lie on another shelf. Then we ask.
        other = !!l && !!me && l.counted_by !== me && (entry.expectedVersion === null || ctx.addMode);
        if (!other) {
          removePending(store(), entry.countId, entry.productId);
          refreshPending();
          setSaving(false);
          setConflict(null);
          if (item && item.product.product_id === entry.productId) closeItem();
          setMsg({ ...tell(`נשמר: ${entry.name} — ${entry.qty.toLocaleString("he-IL")} יח׳.`), total: true });
          focusScan();
          if (l && l.rivhit_baseline_qty == null) void captureBaseline(l.id, l.version).then(() => { if (mountedRef.current) void onLinesChanged(); });
          return;
        }
      }
      setSaving(false);
      refreshPending();
      // He thought that nobody counted it yet: his pieces may lie on another shelf than theirs, so he can add them.
      setConflict({ entry, theirs, version, entered: ctx.entered, addMode: ctx.addMode || other || entry.expectedVersion === null, gone });
      const lost = scanLost(true);
      if (lost) setMsg({ ok: false, text: lost });
      return;
    }
    // A definite refusal: nothing was saved, and retrying would be refused again.
    // Only a count that was approved on another phone can be opened again: until then the number stays here.
    if (err.kind !== "not_draft") removePending(store(), entry.countId, entry.productId);
    refreshPending();
    setSaving(false);
    setMsg({ ok: false, text: `לא נשמר: ${entry.name} — ${entry.qty.toLocaleString("he-IL")} יח׳. ${rpcErrorText(err)}${err.kind === "not_draft" ? " הכמות נשארה במכשיר הזה." : ""} ${scanLost()}`.trim() });
    if (err.kind === "not_draft") void onLinesChanged();
  };

  useEffect(() => { saveWaiting.current = (e) => void attemptSave(e, { entered: e.added ?? e.qty, addMode: e.added !== undefined }); });

  /** `sure` = the high number that he confirmed. */
  const save = (sure?: number) => {
    if (!item || saving || formUnsent()) return;
    if (existing && !isRecount && mode === null) {
      setMsg({ ok: false, text: "בחרו קודם: ״החלפת הכמות״ או ״הוספה לכמות״." });
      return;
    }
    const p = parseCount(qty);
    if (!p.ok) { setMsg({ ok: false, text: p.error }); return; }
    const effMode: SaveMode = isRecount || !existing ? "replace" : (mode ?? "replace");
    const t = resolveTotal(effMode, existing?.counted_qty, p.value);
    if (!t.ok) { setMsg({ ok: false, text: t.error }); return; }
    // R8: an implausible total is never saved without an explicit yes.
    const rec = Number(item.product.stock_quantity ?? 0);
    if (isImplausibleCount(t.value, rec) && sure !== t.value) {
      setMsg({ ok: false, text: implausibleText(t.value, rec), retry: () => saveNow.current(t.value), retryLabel: IMPLAUSIBLE_YES });
      return;
    }
    const entry: PendingEntry = {
      countId, productId: item.product.product_id, name: item.product.name, qty: t.value,
      expectedVersion: existing ? existing.version : null, code: item.code, at: nowMs(), ...(effMode === "add" ? { added: p.value } : {}),
    };
    putPending(store(), entry);
    void attemptSave(entry, { entered: p.value, addMode: effMode === "add" });
  };
  useEffect(() => { saveNow.current = save; });

  const resolveConflict = (choice: "theirs" | "mine" | "add") => {
    if (!conflict) return;
    const { entry, theirs, version, entered, gone } = conflict;
    if (choice === "theirs") {
      removePending(store(), entry.countId, entry.productId);
      refreshPending();
      setConflict(null);
      if (item && item.product.product_id === entry.productId) closeItem();
      setMsg({ ok: true, text: gone ? `״${entry.name}״ נשאר מחוק מהספירה.` : `נשארה הכמות ${theirs?.toLocaleString("he-IL") ?? "השמורה"} ל״${entry.name}״.` });
      focusScan();
      return;
    }
    const qtyNext = choice === "add" && theirs !== null ? theirs + entered : entry.qty;
    const t = resolveTotal("replace", 0, qtyNext);
    if (!t.ok) { setMsg({ ok: false, text: t.error }); return; }
    const next: PendingEntry = { ...entry, qty: t.value, expectedVersion: version, at: nowMs(), added: choice === "add" ? entered : undefined };
    putPending(store(), next);
    setConflict(null);
    void attemptSave(next, { entered, addMode: choice === "add" });
  };

  /** What was said about the number before this one is over. Its "נסו שוב" would save the old number. */
  const overtaken = () => setMsg((m) => (m && !m.ok ? null : m));

  const discardPending = (e: PendingEntry) => {
    removePending(store(), e.countId, e.productId);
    refreshPending();
  };

  /** Said in the card of the open item, beside the button: what went wrong with it, and that it was opened in another
   *  count. At the top of the page that would be behind the header. Only "נשמר" is about the item before it. */
  const inCard = item && !conflict && msg && !msg.total ? msg : null;

  // Under its category, so a line waits until its category is known.
  const recent = recentLines(ffFast ? lines.filter((l) => l.products !== undefined) : lines);
  const visiblePending = pending.filter((p) => !(item && p.productId === item.product.product_id) && !(conflict && conflict.entry.productId === p.productId));

  return (
    <div style={{ display: "grid", gap: "1rem" }}>
      {!canWrite && (
        <p role="note" style={{ ...msgStyle(true), color: tokens.body }}>
          אין לכם הרשאה לספור. הפריטים שנספרו — במסך ״רשימה״.
        </p>
      )}
      {canWrite && !canCount && (
        <p role="note" style={{ ...msgStyle(true), color: tokens.body }}>
          הספירה הזאת בוטלה — אי אפשר להוסיף או לשנות כמויות.
        </p>
      )}
      {!draft && canCount && (
        <p role="note" style={{ ...note, color: tokens.body, fontSize: "0.92rem" }}>
          {reopens
            ? "הספירה כבר אושרה. חיפוש לא משנה בה כלום. סריקת פריט או בחירה בו פותחות אותה מחדש להמשך, ומה שכבר נשלח לרווחית לא ישתנה."
            : "הספירה כבר אושרה. סריקת פריט או בחירה בו פותחות ספירה חדשה, והספירה הזאת לא משתנה."}
        </p>
      )}

      {canWrite && visiblePending.length > 0 && (
        <section aria-label="ערכים שלא נשמרו בשרת" role="alert" style={{ ...card, borderColor: "rgba(180,83,9,0.45)", background: "rgba(180,83,9,0.05)", display: "grid", gap: "0.5rem" }}>
          <div style={{ fontFamily: tokens.rubik, fontWeight: 800, color: WARN }}>
            {visiblePending.length === 1 ? "ערך אחד שמור במכשיר ועוד לא נשמר בשרת" : `${visiblePending.length} ערכים שמורים במכשיר ועוד לא נשמרו בשרת`}
          </div>
          {visiblePending.map((e) => (
            <div key={e.productId} style={{ display: "flex", gap: "0.5rem", alignItems: "center", flexWrap: "wrap" }}>
              <span style={{ flex: 1, minWidth: 160, fontFamily: tokens.assistant, color: tokens.text }}>
                {e.name} — <strong>{e.qty.toLocaleString("he-IL")}</strong> יח׳
              </span>
              <button type="button" disabled={saving} onClick={() => saveWaiting.current(e)} style={{ ...secondaryBtn, minHeight: 44 }}>נסו שוב</button>
              <button type="button" disabled={saving} onClick={() => discardPending(e)} style={{ ...secondaryBtn, minHeight: 44, color: tokens.body }}>ביטול</button>
            </div>
          ))}
        </section>
      )}

      {msg && !inCard && (
        <Said m={msg} more={msg.total && msg.ok && ` ${countedHe(lines.length)}.`}>
          {msg.lineId && verify && verify.lineId === msg.lineId && (
            <span data-testid="inv-verify" style={{ fontSize: "0.85rem", color: verify.state === "ok" ? "#1A7A4D" : tokens.dim, whiteSpace: "nowrap" }}>
              {verify.state === "pending" ? "בודק מול רווחית…" : verify.state === "ok" ? VERIFIED_TEXT : NOT_VERIFIED_TEXT}
            </span>
          )}
          {msg.retry && (
            <button type="button" onClick={msg.retry} disabled={saving || busy} style={{ ...secondaryBtn, minHeight: 44 }}>{msg.retryLabel ?? "נסו שוב"}</button>
          )}
        </Said>
      )}

      {conflict && (
        <section role="alert" aria-label="התנגשות" style={{ ...card, borderColor: "rgba(192,20,60,0.45)", display: "grid", gap: "0.6rem" }}>
          <div style={{ fontFamily: tokens.rubik, fontWeight: 800, color: "#C0143C" }}>{conflict.gone ? "הפריט נמחק מהספירה בינתיים" : "מישהו אחר עדכן את הפריט הזה בינתיים"}</div>
          <p style={{ ...note, color: tokens.text, fontSize: "0.95rem" }}>
            ״{conflict.entry.name}״: {!conflict.gone && <>הכמות השמורה עכשיו בשרת היא{" "}
            <strong data-testid="inv-conflict-theirs">{conflict.theirs !== null ? conflict.theirs.toLocaleString("he-IL") : "לא ידועה"}</strong>.{" "}</>}
            אתם רציתם לשמור <strong>{conflict.entry.qty.toLocaleString("he-IL")}</strong>. מה לעשות?
          </p>
          <div style={{ display: "grid", gap: "0.5rem" }}>
            <button type="button" disabled={saving} onClick={() => resolveConflict("theirs")} style={{ ...secondaryBtn, borderRadius: 12 }}>
              להשאיר {conflict.gone ? "מחוק" : conflict.theirs !== null ? conflict.theirs.toLocaleString("he-IL") : "את הכמות השמורה"}
            </button>
            <button type="button" disabled={saving} onClick={() => resolveConflict("mine")} style={{ ...secondaryBtn, borderRadius: 12 }}>
              {conflict.gone ? "לשמור " : "להחליף ל-"}{conflict.entry.qty.toLocaleString("he-IL")}{!conflict.gone && " (הכמות שלי)"}
            </button>
            {conflict.addMode && conflict.theirs !== null && (
              <button type="button" disabled={saving} onClick={() => resolveConflict("add")} style={{ ...secondaryBtn, borderRadius: 12 }}>
                להוסיף {conflict.entered.toLocaleString("he-IL")} ל-{conflict.theirs.toLocaleString("he-IL")} = {(conflict.theirs + conflict.entered).toLocaleString("he-IL")}
              </button>
            )}
          </div>
        </section>
      )}

      {item && !conflict && (
        <ItemCard
          product={item.product}
          existing={existing}
          recount={isRecount}
          qty={qty}
          setQty={(v) => { if (v !== qty) overtaken(); setQty(v); }}
          mode={isRecount ? "replace" : mode}
          setMode={(m) => { if (m !== mode) overtaken(); setMode(m); }}
          saving={saving}
          onSave={() => save()}
          onCancel={() => { closeItem(); setMsg(null); focusScan(); }}
          onEdit={() => void openEdit(null)}
          onBurst={(code, rest) => { void handleCode(code, rest); }}
          onMissed={() => setMsg({ ok: false, text: saving ? SCAN_MISSED : QTY_MISSED })}
          said={inCard}
          fresh={fresh}
          canEdit={canManage}
          showCost={showCost}
        />
      )}
      {item && !conflict && !editing && canManage && item.code && !codeMatchesProduct(item.code, item.product.sku, item.product.barcode) && (
        <div role="group" aria-label="הקוד שנסרק לא תואם" data-testid="inv-code-mismatch"
          style={{ ...card, borderColor: "rgba(180,83,9,0.45)", background: "rgba(180,83,9,0.06)", display: "grid", gap: "0.55rem" }}>
          <div style={{ fontFamily: tokens.rubik, fontWeight: 800, color: WARN }}>
            הקוד שנסרק לא תואם לקוד של הפריט
          </div>
          <div style={{ fontFamily: tokens.assistant, fontSize: "0.92rem", color: tokens.text, display: "grid", gap: "0.15rem" }}>
            <span>נסרק: <strong dir="ltr">{item.code}</strong></span>
            <span>בפריט: מק״ט <strong dir="ltr">{item.product.sku || "—"}</strong>{item.product.barcode ? <> · ברקוד <strong dir="ltr">{item.product.barcode}</strong></> : null}</span>
          </div>
          <span style={note}>אם הפריט שבידכם הוא הנכון, אפשר לתקן את הקוד ברווחית עכשיו. תראו לפני ואחרי, ושום דבר לא נשלח עד שתאשרו.</span>
          <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
            {/* Rivhit shows the part number (מק״ט) as the item's "ברקוד", and the site scans it: that is the field to fix. */}
            <button type="button" data-testid="inv-fix-code" onClick={() => void openEdit({ sku: item.code! })}
              style={{ ...bigBtn(false), width: "auto", flex: 1, minWidth: 150 }}>עדכון הברקוד לקוד שנסרק</button>
          </div>
        </div>
      )}
      {formComing && <p role="status" style={note}>טוען…</p>}
      {item && editing && canManage && (
        <Suspense fallback={<p role="status" style={note}>טוען…</p>}>
          <ItemEdit key={`${item.product.product_id}:${editPrefill?.barcode ?? ""}:${editPrefill?.sku ?? ""}`} product={item.product} simulation={simulation}
            initialBarcode={editPrefill?.barcode} initialSku={editPrefill?.sku} onSaved={() => { formSaved.current = true; }} onClose={closeEdit} />
        </Suspense>
      )}

      {canCount && (
        <section aria-label="סריקה" style={{ ...card, display: "grid", gap: "0.9rem" }}>
          <button type="button" onClick={() => { setMsg(null); setCamera(true); }} disabled={saving} style={bigBtn(saving)}>
            <span aria-hidden="true">📷 </span>סריקת ברקוד
          </button>
          <WedgeInput ref={wedgeRef} onScan={onScan} onMissed={onMissed} disabled={saving && !ffFast} />
          {busy && <p role="status" style={note}>מחפש…</p>}

          {notFound && (
            <Said m={notFound}><span>ברקוד לא נמצא: <span dir="ltr">{notFound.code}</span>. חפשו את הפריט לפי שם למטה.</span></Said>
          )}

          {notFound && similarFor && similarFor.code === notFound.code && (
            <div role="group" aria-label="פריטים דומים" data-testid="inv-similar" style={{ display: "grid", gap: "0.45rem" }}>
              <div style={{ fontFamily: tokens.rubik, fontWeight: 800, color: WARN }}>
                אולי התכוונתם לאחד מאלה? (הקוד שנסרק: <span dir="ltr">{similarFor.code}</span>)
              </div>
              {similarFor.items.map((p) => (
                <ProductRow key={p.product_id} p={p} onPick={() => pick(p, similarFor.code)} />
              ))}
              <span style={note}>בחרו רק אם זה הפריט שבידיכם. הכמות לא נשמרת עד שתזינו ותשמרו.</span>
            </div>
          )}

          {choices && (
            <div role="group" aria-label="בחירת פריט" style={{ display: "grid", gap: "0.45rem" }}>
              <div style={{ fontFamily: tokens.rubik, fontWeight: 800, color: WARN }}>
                לקוד <span dir="ltr">{choices.code}</span> יש {choices.items.length} פריטים — בחרו את הנכון:
              </div>
              {choices.items.map((p) => (
                <ProductRow key={p.product_id} p={p} onPick={() => pick(p, choices.code)} />
              ))}
            </div>
          )}

          <div style={{ display: "grid", gap: "0.35rem" }}>
            <label style={labelStyle} htmlFor="inv-search">חיפוש ידני — שם או מק״ט</label>
            <div style={{ display: "flex", gap: "0.5rem" }}>
              <input id="inv-search" ref={searchRef} value={q} onChange={(e) => setQ(e.target.value)} type="search" maxLength={64} autoComplete="off" enterKeyHint="search"
                onKeyDown={onSearchKey}
                style={{ ...field, flex: 1, minWidth: 0 }} />
              <button type="button" onClick={() => void runSearch()} disabled={busy} style={{ ...secondaryBtn, whiteSpace: "nowrap" }}>חיפוש</button>
            </div>
          </div>
          {results && (
            <div role="group" aria-label="תוצאות חיפוש" style={{ display: "grid", gap: "0.45rem" }}>
              {results.length === 0 ? <p style={note}>לא נמצאו פריטים.</p> : results.map((p) => (
                <ProductRow key={p.product_id} p={p} onPick={() => pick(p, null)} />
              ))}
              {results.length === SEARCH_MAX && <p style={note}>מוצגים {SEARCH_MAX} הפריטים הראשונים. לא מצאתם? הוסיפו עוד מילה מהשם.</p>}
            </div>
          )}
        </section>
      )}

      {recent.length > 0 && (
        <details open data-testid="inv-recent" style={{ ...card, padding: "0.6rem 0.85rem" }}>
          <summary style={{ ...summaryRow, fontFamily: tokens.rubik, fontWeight: 700, color: tokens.text }}>
            נספרו לאחרונה ({recent.length.toLocaleString("he-IL")} מתוך {lines.length.toLocaleString("he-IL")}) — לפי קטגוריה
          </summary>
          <div style={{ display: "grid", gap: "0.45rem", marginTop: "0.5rem" }}>
            {groupByCategory(recent, (l) => lineCategory(l), (l) => l.product_name).map((g) => (
              <div key={g.category} style={{ display: "grid", gap: "0.25rem" }}>
                <div style={{ fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.85rem", color: tokens.body }}>{g.category}</div>
                {g.items.map((l) => (
                  <div key={l.id} style={{ display: "flex", gap: "0.5rem", alignItems: "baseline", fontFamily: tokens.assistant, fontSize: "0.9rem", color: tokens.text }}>
                    <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>{l.product_name}</span>
                    {l.products?.is_active === false && <CategoryTag category={g.category} hidden />}
                    <strong>{l.counted_qty.toLocaleString("he-IL")}</strong>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </details>
      )}

      {camera && (
        <Scanner
          onDetected={(code) => { setCamera(false); void handleCode(code, undefined, false, true); }}
          onClose={(error) => { setCamera(false); if (error) setMsg({ ok: false, text: error }); focusScan(); }}
        />
      )}
    </div>
  );
}

const RECENT = 8;
/** The most recently counted lines (lines arrive newest first, but do not rely on it). */
function recentLines(lines: Line[]): Line[] {
  return lines.slice().sort((a, b) => (b.counted_at ?? "").localeCompare(a.counted_at ?? "")).slice(0, RECENT);
}

function ProductRow({ p, onPick }: { p: Product; onPick: () => void }) {
  return (
    <button type="button" onClick={onPick}
      style={{ display: "flex", flexDirection: "column", alignItems: "stretch", textAlign: "right", gap: "0.15rem", minHeight: 56, padding: "0.6rem 0.8rem", borderRadius: 12, border: `1px solid ${tokens.border}`, background: "#fff", cursor: "pointer", fontFamily: tokens.assistant, color: tokens.text }}>
      <strong style={{ fontFamily: tokens.rubik, fontSize: "1rem", overflowWrap: "anywhere" }}>{p.name}</strong>
      <span style={{ fontSize: "0.82rem", color: tokens.dim }}>
        מק״ט <span dir="ltr">{p.sku || "—"}</span>{p.barcode ? <> · ברקוד <span dir="ltr">{p.barcode}</span></> : null}
        {" · "}ברווחית: {Number(p.stock_quantity ?? 0).toLocaleString("he-IL")}
      </span>
      <ProductCategory p={p} />
    </button>
  );
}
