"use client";

// Correct a quote, and the editor that "הצעה חדשה" (NewView) shares.
//
// Three things keep a worker's edits safe:
//  * Every change is written to localStorage at once, before React draws it. The
//    draft goes away only after the server confirmed that exact content (submit).
//  * Every save carries the base hash and the version the edits were made on, so
//    the server refuses it when the quote or the correction moved on meanwhile.
//    Then the edits are moved over in front of the user, never silently.
//  * What is reviewed and submitted is what the SERVER stored (its prices), not
//    what this screen computed.

import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ChangeEvent, type FocusEvent, type KeyboardEvent, type ReactNode } from "react";
import ProductImage from "../../../components/ProductImage";
import { ils, tokens } from "../../../../lib/ui";
import { featureFlags } from "../../../../lib/featureFlags";
import { WEDGE_IDLE_MS, WEDGE_MAX_AVG_MS, WEDGE_MAX_GAP_MS } from "../../../../lib/inventory";
import { normalizeHe } from "../../../../lib/searchRank";
import {
  applyPicking, baseToEdit, cleanComments, correctionStatusLabel, countHe, diffLines, formatQty, formatQuoteDate, hasEmoji, isItemLine, isWholeBarcode, lineTotal, newUuid, normText, openPairText, parseQuantity,
  parseQuotePrice, productToEdit, quoteErrorText, rebaseLines, round2, serverPrice, storedToEdit, toCents, toClientLines,
  type Correction, type CorrectionGet, type CorrectionStatus, type EditLine, type Mark, type ParsedNumber, type PickStore, type ProductInfo, type Products, type QuoteAccess, type QuoteCustomer, type QuoteError,
  type QuoteGet, type QuoteLine, type StoredLine, type Tone, type UnmatchedEdit,
} from "../../../../lib/quotes";
import { DRAFT_PREFIX } from "../../../../lib/quotesDevice";
import { SCAN_MISSED, useQtyBurstGuard } from "../../inventory/components/WedgeInput";
import {
  approveCorrection, browserStorage, cancelCorrection, fetchCorrection, fetchDetails, fetchQuote, getPickStore, lockQuote, rebaseCorrection, reopenCorrection, saveCorrection, sendCorrection, submitCorrection, unlockQuote,
  type EditViewProps, type NavTarget, type ViewProps,
} from "./api";
import CustomerPicker, { CustomerTermsPills } from "./CustomerPicker";
import DiffTable, { CommentsDiff, ReviewWarnings, UnmatchedList } from "./DiffTable";
import { useNoteScan } from "./noteScan";
import ProductPicker, { useProductScan, type Said } from "./ProductPicker";
import { CorrectionPill, DroppedMarks, feedback, notAllowedText, Notice, Pill } from "./StatusBits";
import Link from "next/link";
import { bigBtn, card, choiceBtn, field, h2, labelStyle, muted, row, smallBtn, stack, TONE, toneBox } from "./styles";
import { useTapGuard } from "./tapGuard";

const ffFast = featureFlags.ff_staff_fast;
const MAX_LINES = 300;
const LOCK_RENEW_MS = 60_000;
/** The server's lock lives 3 minutes; ours counts as gone a little earlier. */
const LOCK_LIFE_MS = 170_000;

// --------------------------------------------------------------- the draft --

/** `k` = a stable key: s<line> for a source line, a<uuid> for an added one. */
type DraftLine = EditLine & { k: string };
export type Draft = {
  v: 1; at: number;
  id: string; kind: "correction" | "new"; number: number | null; customer: QuoteCustomer | null;
  base_hash: string | null; base_lines: QuoteLine[]; src_comments: string;
  lines: DraftLine[];
  /** Exactly as typed. null = the source's comments stay. */
  comments: string | null; reason: string;
  /** The version the server confirmed last. 0 = it confirmed none. */
  version: number;
  status: CorrectionStatus | null;
  /** The base the SERVER holds. Different from base_hash = the next save is a rebase. */
  server_hash: string | null;
  /** The content the server confirmed. */
  saved: string | null;
  /** Contents sent whose answer never came: the server may hold one of them. */
  sent: string[];
  /** Added products, so they have a name and a price without a network too. */
  products: Products;
  /** Edits that did not fit the changed quote. */
  left: UnmatchedEdit[];
};

const ordered = (d: Draft): DraftLine[] => [
  ...d.lines.filter((l) => l.src_line !== null).sort((a, b) => a.src_line! - b.src_line!), ...d.lines.filter((l) => l.src_line === null),
];
const ownComments = (d: Draft): string | null =>
  d.comments === null || cleanComments(d.comments) === cleanComments(d.src_comments) ? null : cleanComments(d.comments);
const clientLines = (d: Draft) => toClientLines(ordered(d), d.base_lines, d.products);
/** The content of a draft, comparable with what the server holds. */
const contentOf = (d: Draft): string => JSON.stringify([
  d.base_hash, d.customer?.rivhit_id ?? null, ownComments(d), normText(d.reason), clientLines(d).map((l) => [l.src_line, l.item_id, toCents(l.quantity), l.price_nis === null ? null : toCents(l.price_nis)]),
]);
const isDirty = (d: Draft) => contentOf(d) !== d.saved;
/** Nothing worth keeping: just opened, or everything was changed back. */
const isUntouched = (d: Draft) => {
  if (d.version > 0 || d.sent.length || normText(d.reason) || ownComments(d) !== null) return false;
  if (d.kind === "new") return !d.customer && !d.lines.length;
  return d.lines.length === d.base_lines.length && !diffLines(d.base_lines, d.lines, d.products).changes.length;
};
const withKeys = (lines: readonly EditLine[]): DraftLine[] => lines.map((l) => ({ ...l, k: (l as DraftLine).k ?? (l.src_line === null ? `a${newUuid()}` : `s${l.src_line}`) }));
const pickProducts = (lines: readonly EditLine[], from: Products): Products => {
  const out: Products = {};
  for (const l of lines) if (l.src_line === null && from[String(l.item_id)]) out[String(l.item_id)] = from[String(l.item_id)];
  return out;
};

const blank = (kind: Draft["kind"]): Draft => ({
  v: 1, at: Date.now(), id: newUuid(), kind, number: null, customer: null, base_hash: null, base_lines: [], src_comments: "", lines: [], comments: null, reason: "",
  version: 0, status: null, server_hash: null, saved: null, sent: [], products: {}, left: [],
});
const sourceComments = (q: QuoteGet): string => String((q.details as { comments?: unknown } | null)?.comments ?? q.quote.comments ?? "");
const fromQuote = (q: QuoteGet): Draft => ({
  ...blank("correction"), number: q.quote.number, base_hash: q.quote.details_hash, base_lines: q.lines ?? [], src_comments: sourceComments(q), lines: withKeys(baseToEdit(q.lines ?? [])),
});
function fromServer(g: CorrectionGet, q: QuoteGet | null): Draft {
  const c = g.correction;
  const lines = withKeys(storedToEdit(c.lines));
  const d: Draft = {
    ...blank(c.kind), id: c.id, number: c.source_number, base_hash: g.base_hash, base_lines: g.base_lines ?? [], src_comments: q ? sourceComments(q) : "",
    customer: c.kind === "new" ? { rivhit_id: c.customer_id, name: c.customer_name ?? "", city: null, phone: null, discount_percent: g.customer?.discount_percent ?? null, price_list_id: g.customer?.price_list_id ?? null } : null,
    lines, comments: c.comments, reason: c.reason ?? "", version: c.version, status: c.status, server_hash: g.base_hash, products: pickProducts(lines, g.products),
  };
  return { ...d, saved: contentOf(d) };
}

export const draftKey = (userId: string, what: string | number) => `${DRAFT_PREFIX}:${userId}:${what}`;
export function readDraft(key: string): Draft | null {
  try {
    const d = JSON.parse(browserStorage()?.getItem(key) ?? "null") as Draft | null;
    if (!d || d.v !== 1 || typeof d.id !== "string" || !Array.isArray(d.lines) || !Array.isArray(d.base_lines) || !Array.isArray(d.sent)) return null;
    return isUntouched(d) ? null : d;
  } catch { return null; }
}
/** False = this browser refuses to store. */
function writeDraft(key: string, d: Draft | null): boolean {
  try {
    const s = browserStorage();
    if (!s) return !d;
    // `dirty` is for the other screens (lib/quotesDevice.ts): there is something here that the server does not have.
    if (d && !isUntouched(d)) s.setItem(key, JSON.stringify({ ...d, at: Date.now(), dirty: isDirty(d) }));
    else s.removeItem(key);
    return true;
  } catch { return false; }
}

/** The local draft on top of the server's copy. `theirs` = both changed: ask. */
export function mergeDrafts(local: Draft | null, server: Draft): { draft: Draft; theirs: Draft | null } {
  if (!local || !isDirty(local)) return { draft: server, theirs: null };
  const now = contentOf(server);
  if (now === contentOf(local)) return { draft: server, theirs: null };
  if (local.id === server.id && (local.version === server.version || local.saved === now || local.sent.includes(now))) {
    return { draft: { ...local, version: server.version, status: server.status, server_hash: server.server_hash, saved: now, sent: [] }, theirs: null };
  }
  return { draft: local, theirs: server };
}
const keepMine = (mine: Draft, server: Draft): Draft => ({ ...mine, id: server.id, version: server.version, status: server.status, server_hash: server.server_hash, saved: server.saved, sent: [] });

// ------------------------------------------------------- opening a draft ----

export type Stop = {
  kind: "stop"; tone: Tone; text: string;
  /** Another quote or correction to go to. */
  go?: { label: string; to: NavTarget };
  /** It may be reopened for editing. */
  reopen?: Correction;
  /** An approver may release this lock. */
  locked?: boolean;
  retry?: boolean;
};
export type Ready = {
  kind: "ready"; draft: Draft; theirs: Draft | null; quote: QuoteGet | null;
  /** The quote changed since the edits were made. */
  changed: boolean;
  /** Rivhit was not asked: this is the saved copy. */
  offline: boolean;
  /** Rivhit was asked and did not answer. The server has a copy, and everything works with it. */
  silent: boolean;
  dropped: Mark[]; correction: Correction | null;
};

/** null = this correction may be edited here. */
export function whyNotEditable(g: CorrectionGet, userId: string, access: QuoteAccess): Stop | null {
  const c = g.correction;
  const isNew = c.kind === "new";
  if (c.created_by !== userId && !access.approve) {
    return { kind: "stop", tone: "warn", text: isNew ? `ההצעה החדשה הזאת שייכת לעובד אחר${c.created_name ? `: ${c.created_name}` : ""}.` : `כבר יש תיקון פתוח${c.created_name ? ` של ${c.created_name}` : ""} להצעה הזאת. המצב: ${correctionStatusLabel(c.status)}. כדי לשנות אותו פנו למנהל.` };
  }
  const go = access.approve ? { label: "למסך האישורים", to: { view: "approvals", c: c.id } as NavTarget } : undefined;
  if (c.status === "draft" || (c.status === "submitted" && access.approve)) return null;
  if (c.status === "submitted") return { kind: "stop", tone: "info", text: isNew ? "ההצעה החדשה נשלחה וממתינה לאישור." : "התיקון נשלח וממתין לאישור.", reopen: c };
  if (c.status === "rejected" || c.status === "failed") {
    // With a changed source it cannot be reopened as it is: the edits are moved first.
    if (c.kind === "correction" && g.source_changed) return null;
    return { kind: "stop", tone: "warn", text: c.status === "rejected" ? `${isNew ? "ההצעה החדשה הוחזרה" : "התיקון הוחזר"} לתיקון. הסיבה: ${c.reject_reason ?? ""}` : `השליחה לרווחית נכשלה ולא נוצר מסמך. אפשר לתקן ולשלוח שוב.`, reopen: c };
  }
  if (c.status === "done") return { kind: "stop", tone: "ok", text: isNew ? "ההצעה החדשה הושלמה." : "התיקון הושלם.", ...(c.new_number ? { go: { label: `להצעה ${c.new_number}`, to: { q: c.new_number } } } : {}) };
  if (c.status === "cancelled") return { kind: "stop", tone: "neutral", text: isNew ? "ההצעה החדשה בוטלה." : "התיקון בוטל." };
  return { kind: "stop", tone: c.two_open || c.status === "needs_attention" ? "bad" : "info", text: `אי אפשר לערוך עכשיו. המצב: ${correctionStatusLabel(c.status)}.`, go };
}

const failStop = (e: QuoteError, draft: Draft | null): Stop => ({ kind: "stop", tone: "bad", text: quoteErrorText(e) + (draft ? " הטיוטה שלכם שמורה במכשיר הזה." : ""), retry: true });

/** Everything that must be known before the first edit. Takes no lock. */
async function openCorrection(p: { number: number; cid: string | null; store: PickStore; userId: string; access: QuoteAccess; key: string }): Promise<Ready | Stop> {
  let local = readDraft(p.key);
  const since = p.store.beginFetch();
  // Read while Rivhit is being asked, and used only if nothing moved until Rivhit answered (below).
  const early = ffFast && p.cid ? fetchCorrection(p.cid) : null;
  const d = await fetchDetails(p.number);
  let quote: QuoteGet | null = null;
  const offline = !d.ok;
  if (d.ok) {
    quote = d.data.quote;
    p.store.setServer(quote, since);
  } else {
    // Only a missing connection lets the work go on without Rivhit's answer.
    if (d.err.code !== "NETWORK") return failStop(d.err, local);
    quote = p.store.getSnapshot().data;
    if (!quote) { const r = await fetchQuote(p.number); quote = r.ok ? r.data : null; }
    if (!quote?.lines && !local) return failStop(d.err, null);
  }
  const q = quote?.quote;
  if (q?.replaced_by) return { kind: "stop", tone: "info", text: `ההצעה הוחלפה בהצעה ${q.replaced_by}. את התיקון עושים שם.`, go: { label: `להצעה ${q.replaced_by}`, to: { q: q.replaced_by } } };
  if (q?.is_reversal) return { kind: "stop", tone: "bad", text: "זה מסמך ביטול של רווחית, לא הצעת מחיר. אי אפשר לתקן אותו." };
  if (q?.is_cancelled) return { kind: "stop", tone: "bad", text: "ההצעה בוטלה ברווחית ואי אפשר לתקן אותה." };
  if (q?.made_by) {
    return {
      kind: "stop", tone: "bad", text: openPairText(q) ?? "", retry: true,
      ...(p.access.approve ? { go: { label: "לטיפול בתיקון", to: { view: "approvals", c: q.made_by.id } } } : q.made_by.source_number ? { go: { label: `להצעה ${q.made_by.source_number}`, to: { q: q.made_by.source_number, old: true } } } : {}),
    };
  }
  if (d.ok && d.data.correctable?.ok !== true) return { kind: "stop", tone: "warn", text: `אי אפשר לתקן את ההצעה הזאת כאן: ${d.data.correctable?.reason || "היא לא מתאימה לתיקון."}` };

  const open = quote?.correction ?? null;
  if (p.cid && open && open.id !== p.cid) {
    return { kind: "stop", tone: "warn", text: `יש להצעה הזאת תיקון אחר פתוח${open.created_name ? ` של ${open.created_name}` : ""}. המצב: ${correctionStatusLabel(open.status)}.`, ...(access(p, open) ? { go: { label: "לתיקון הפתוח", to: { q: p.number, view: "edit", c: open.id } } } : {}) };
  }
  // An approver sees whose correction it is before he goes into it.
  if (!p.cid && open && open.created_by !== p.userId && open.id !== local?.id) {
    return {
      kind: "stop", tone: "warn", text: `כבר יש תיקון פתוח${open.created_name ? ` של ${open.created_name}` : ""} להצעה הזאת. המצב: ${correctionStatusLabel(open.status)}.${p.access.approve ? "" : " כדי לשנות אותו פנו למנהל."}`,
      ...(p.access.approve ? { go: { label: "פתיחת התיקון", to: { q: p.number, view: "edit", c: open.id } } } : {}),
    };
  }
  const id = p.cid ?? open?.id ?? (local && (local.version > 0 || local.sent.length) ? local.id : null);
  const ready = (r: Partial<Ready> & { draft: Draft }): Ready => ({ kind: "ready", theirs: null, quote, offline, silent: d.ok && d.data.stale === true, changed: false, dropped: d.ok ? d.data.dropped_marks ?? [] : [], correction: null, ...r });
  const live = d.ok ? quote?.quote.details_hash ?? null : null;
  if (id) {
    const e = d.ok && open?.id === id ? await early : null;
    const same = !!e?.ok && e.data.correction.version === open!.version && e.data.source_changed === (e.data.base_hash !== live);
    const g = same ? e : await fetchCorrection(id);
    if (g.ok) {
      if (g.data.correction.source_number !== p.number) return { kind: "stop", tone: "bad", text: "הקישור לא מתאים להצעה הזאת." };
      const why = whyNotEditable(g.data, p.userId, p.access);
      const over = g.data.correction.status === "cancelled" || g.data.correction.status === "done";
      if (why && !(over && !p.cid)) return why;
      if (!why) {
        const m = mergeDrafts(local, fromServer(g.data, g.data.source_changed ? null : quote));
        return ready({ ...m, changed: g.data.source_changed || (live !== null && m.draft.base_hash !== live), correction: g.data.correction });
      }
      // Our correction was cancelled elsewhere: unsaved edits go on as a new one.
      local = local && isDirty(local) ? { ...local, id: newUuid(), version: 0, status: null, server_hash: null, saved: null, sent: [] } : null;
    } else if (g.err.code === "QUOTE_NOT_FOUND" && local?.id === id) {
      local = { ...local, version: 0, status: null, server_hash: null, saved: null, sent: [] }; // the first save never arrived
    } else if (g.err.code !== "NETWORK" || local?.id !== id) {
      return failStop(g.err, local);
    }
  }
  if (local) return ready({ draft: local, changed: live !== null && local.base_hash !== live });
  if (!quote?.lines || !quote.quote.details_hash) return failStop({ code: "QUOTE_NO_DETAILS", value: null, message: "", retryable: true }, null);
  return ready({ draft: fromQuote(quote) });
}
const access = (p: { userId: string; access: QuoteAccess }, c: Correction) => p.access.approve || c.created_by === p.userId;

/** The same for a new quote: no source, no lock. */
export async function openNew(p: { cid: string | null; userId: string; access: QuoteAccess; key: string }): Promise<Ready | Stop> {
  const local = readDraft(p.key);
  const ready = (draft: Draft, r: Partial<Ready> = {}): Ready => ({ kind: "ready", draft, theirs: null, quote: null, changed: false, offline: false, silent: false, dropped: [], correction: null, ...r });
  const id = p.cid ?? (local && (local.version > 0 || local.sent.length) ? local.id : null);
  if (!id) return ready(local ?? blank("new"));
  const g = await fetchCorrection(id);
  if (!g.ok) {
    if (g.err.code === "QUOTE_NOT_FOUND" && local?.id === id) return ready({ ...local, version: 0, status: null, saved: null, sent: [] });
    if (g.err.code === "NETWORK" && local?.id === id) return ready(local, { offline: true });
    return failStop(g.err, local);
  }
  if (g.data.correction.kind !== "new") return { kind: "stop", tone: "bad", text: "הקישור לא מתאים להצעה חדשה." };
  const why = whyNotEditable(g.data, p.userId, p.access);
  if (why && !p.cid) { writeDraft(p.key, null); return ready(blank("new")); }
  if (why) return why;
  return ready(blank("new"), { ...mergeDrafts(local?.id === id ? local : null, fromServer(g.data, null)), correction: g.data.correction });
}

// ------------------------------------------------------------ the edit lock --

/** Lock calls go one after the other: leaving and coming straight back must not
 *  let the old "unlock" arrive after the new "lock". */
let lockChain: Promise<unknown> = Promise.resolve();
function inOrder<T>(fn: () => Promise<T>): Promise<T> {
  const p = lockChain.then(fn, fn);
  lockChain = p.then(() => undefined, () => undefined);
  return p;
}

// -------------------------------------------------------------- the screen --

export default function EditView({ number, correctionId, ...common }: EditViewProps) {
  const { user, access: can, navigate } = common;
  const store = useMemo(() => getPickStore(user, number), [user, number]);
  const key = draftKey(user.id, number);
  const [opened, setOpened] = useState<{ no: number; r: Ready | Stop } | null>(null);
  const [no, setNo] = useState(0);
  /** null = ours. Otherwise who holds it now. */
  const [lostTo, setLostTo] = useState<string | null>(null);
  const alive = useRef(true);
  const heldUntil = useRef(0);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const release = useCallback(() => {
    // Only our own live lock: an approver's "unlock" would throw out someone else.
    if (Date.now() < heldUntil.current) void inOrder(() => unlockQuote(number));
    heldUntil.current = 0;
  }, [number]);
  const takeLock = useCallback(() => inOrder(async () => {
    const at = Date.now();
    const r = await lockQuote(number);
    if (r.ok && r.data.ok) {
      heldUntil.current = at + LOCK_LIFE_MS;
      if (!alive.current) release();
    }
    return r;
  }), [number, release]);
  useEffect(() => release, [release]);

  useEffect(() => {
    let live = true;
    void (async () => {
      let r = await openCorrection({ number, cid: correctionId, store, userId: user.id, access: can, key });
      if (r.kind === "ready" && live) {
        const l = await takeLock();
        if (l.ok && !l.data.ok) r = { kind: "stop", tone: "warn", locked: true, retry: true, text: `ההצעה בעריכה אצל ${l.data.lock_name || "עובד אחר"}. אפשר לתקן אחרי שיסיימו.` };
        else if (!l.ok && l.err.code !== "NETWORK" && l.err.code !== "SERVER") r = failStop(l.err, readDraft(key));
      }
      if (!live) return;
      setLostTo(null);
      setOpened({ no, r });
    })();
    return () => { live = false; };
  }, [no, number, correctionId, store, user.id, can, key, takeLock]);

  const editing = opened?.no === no && opened.r.kind === "ready";
  useEffect(() => {
    if (!editing) return;
    const renew = () => {
      if (document.visibilityState !== "visible" || heldUntil.current < 0) return;
      void takeLock().then((r) => {
        if (!alive.current || !r.ok) return;
        setLostTo(r.data.ok ? null : r.data.lock_name || "עובד אחר");
      });
    };
    const t = setInterval(renew, LOCK_RENEW_MS);
    document.addEventListener("visibilitychange", renew);
    window.addEventListener("online", renew);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", renew); window.removeEventListener("online", renew); };
  }, [editing, takeLock]);

  const reload = useCallback(() => setNo((n) => n + 1), []);
  const finished = useCallback(() => { release(); heldUntil.current = -1; }, [release]);

  const r = opened?.no === no ? opened.r : null;
  return (
    <div style={stack("0.75rem")}>
      <h1 style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.3rem", color: tokens.text, margin: 0 }}>תיקון הצעה {number}</h1>
      {!r && <p role="status" style={muted}>בודק את ההצעה מול רווחית…</p>}
      {r?.kind === "stop" && (
        <StopScreen r={r} draftKeyOf={key} navigate={navigate} onReload={reload} back={{ label: `חזרה להצעה ${number}`, to: { q: number } }}
          onUnlock={r.locked && can.approve ? async () => {
            const u = await inOrder(() => unlockQuote(number));
            if (alive.current && u.ok) reload();
            return u.ok ? null : quoteErrorText(u.err);
          } : undefined} />
      )}
      {r?.kind === "ready" && (
        <Editor key={no} {...common} opened={r} storageKey={key} store={store} lostTo={lostTo} onReload={reload} onFinished={finished} back={{ label: `חזרה להצעה ${number}`, to: { q: number } }} />
      )}
    </div>
  );
}

export function StopScreen({ r, draftKeyOf, navigate, onReload, onUnlock, back }: {
  r: Stop; draftKeyOf: string; navigate: ViewProps["navigate"]; onReload: () => void; onUnlock?: () => Promise<string | null>; back: { label: string; to: NavTarget };
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [kept, setKept] = useState(() => !!readDraft(draftKeyOf));
  const reopen = async () => {
    if (!r.reopen) return;
    setBusy(true);
    const a = await reopenCorrection(r.reopen.id, r.reopen.version);
    setBusy(false);
    if (a.ok || a.err.code === "QUOTE_CONFLICT" || a.err.code === "QUOTE_BAD_STATUS") onReload(); else setErr(quoteErrorText(a.err));
  };
  return (
    <div style={stack("0.6rem")}>
      <Notice tone={r.tone} testId="q-stop" alert={r.tone === "bad"}>{r.text}</Notice>
      {kept && (
        <Notice tone="neutral">
          <span style={row}>
            <span style={{ flex: "1 1 180px" }}>השינויים שלא נשמרו עדיין שמורים במכשיר הזה.</span>
            <button type="button" onClick={() => { if (window.confirm("למחוק את השינויים שלא נשמרו מהמכשיר?")) { writeDraft(draftKeyOf, null); setKept(false); } }} style={smallBtn}>מחיקת השינויים</button>
          </span>
        </Notice>
      )}
      {err && <Notice tone="bad" alert>{err}</Notice>}
      <div style={row}>
        {r.reopen && <button type="button" data-testid="q-reopen" disabled={busy} onClick={() => void reopen()} style={smallBtn}>{busy ? "פותח…" : "פתיחה מחדש לעריכה"}</button>}
        {r.go && <button type="button" onClick={() => navigate(r.go!.to)} style={smallBtn}>{r.go.label}</button>}
        {r.retry && <button type="button" onClick={onReload} style={smallBtn}>נסו שוב</button>}
        {onUnlock && <button type="button" disabled={busy} style={smallBtn} onClick={() => {
          if (!window.confirm("לשחרר את ההצעה? מי שעורך אותה עכשיו לא יוכל לשמור.")) return;
          setBusy(true);
          void onUnlock().then((e) => { setBusy(false); if (e) setErr(e); });
        }}>שחרור הנעילה</button>}
        <button type="button" onClick={() => navigate(back.to)} style={smallBtn}>{back.label}</button>
      </div>
    </div>
  );
}

// --------------------------------------------------------------- the editor --

type Msg = { tone: "ok" | "warn" | "bad"; text: string };
type Step =
  | { s: "edit" }
  | { s: "conflict"; theirs: Draft }
  | { s: "rebase"; quote: QuoteGet; lines: EditLine[]; unmatched: UnmatchedEdit[] }
  | { s: "review"; g: CorrectionGet }
  | { s: "done"; status: CorrectionStatus; allowed: boolean; missing: boolean };

/** Codes after which the whole situation must be read again. The draft stays. */
const REOPEN_CODES = ["QUOTE_OPEN_CORRECTION", "QUOTE_BAD_STATUS", "QUOTE_NOT_YOURS", "QUOTE_REPLACED", "QUOTE_UNFINISHED", "QUOTE_CANCELLED", "QUOTE_CLOSED", "QUOTE_REVERSAL", "QUOTE_SENDING", "QUOTE_LOCKED"];

const rebaseStep = (d: Draft, quote: QuoteGet): Step => ({ s: "rebase", quote, ...rebaseLines(d.base_lines, quote.lines ?? [], d.lines) });

export function Editor({ opened, storageKey, store, lostTo, access: can, user, navigate, sending, onReload, onFinished, back }: ViewProps & {
  opened: Ready; storageKey: string; store: PickStore | null; lostTo: string | null; onReload: () => void; onFinished: () => void; back: { label: string; to: NavTarget };
}) {
  const isNew = opened.draft.kind === "new";
  const [draft, setDraft] = useState<Draft>(() => {
    // Someone without the right to prices cannot save a price a manager set.
    const d = opened.draft;
    return can.prices ? d : { ...d, lines: d.lines.map((l) => (l.price_nis === null ? l : { ...l, price_nis: null })) };
  });
  const resetPrices = !can.prices && opened.draft.lines.some((l) => l.price_nis !== null);
  /** Always the newest draft: a scanner is faster than a render. */
  const now = useRef(draft);
  const latest = useCallback(() => now.current, []);
  const closed = useRef(false);
  const [unsaved, setUnsaved] = useState(false);
  const [msg, setMsg] = useState<Msg | null>(null);
  const put = useCallback((d: Draft) => {
    now.current = d;
    if (!closed.current) setUnsaved(!writeDraft(storageKey, d));
    setDraft(d);
  }, [storageKey]);

  /** A change by the user: the last message was about what was there before. */
  const edit = useCallback((d: Draft) => { setMsg(null); put(d); }, [put]);

  const [quote, setQuote] = useState(opened.quote);
  const [step, setStep] = useState<Step>(() => opened.theirs ? { s: "conflict", theirs: opened.theirs } : opened.changed && opened.quote ? rebaseStep(opened.draft, opened.quote) : { s: "edit" });
  const [busy, setBusy] = useState<"" | "save" | "review" | "submit" | "cancel" | "rebase">("");
  /** The fields that hold something illegal. */
  const [bad, setBad] = useState<ReadonlySet<string>>(new Set());
  const badNow = useRef(bad);
  const wrong = useCallback((id: string, is: boolean) => {
    if (badNow.current.has(id) === is) return;
    const n = new Set(badNow.current);
    if (is) n.add(id); else n.delete(id);
    badNow.current = n;
    setBad(n);
  }, []);
  /** Scanned products that are still being looked for. */
  const looking = useRef(0);
  const onLook = useCallback((n: number) => { looking.current += n; }, []);
  /** "Which product was it?" is still open: what he scanned is not in the quote. */
  const asking = useRef(false);
  const onAsk = useCallback((is: boolean) => { asking.current = is; }, []);
  const [offline, setOffline] = useState(opened.offline);
  /** What is in the box: asked in the review (TakenOrBack), and nothing is sent before he said it. */
  const [unanswered, setUnanswered] = useState(false);
  /** With the answer the question goes, and "send" slides up to where it stood. */
  const answered = useTapGuard(String(unanswered));
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const goStep = (s: Step) => { setStep(s); setMsg(null); window.scrollTo({ top: 0 }); };
  const fail = (e: QuoteError) => setMsg({ tone: "bad", text: quoteErrorText(e) + (e.code === "NETWORK" || e.code === "SERVER" ? " השינויים שמורים במכשיר." : "") });

  /** The live quote. True = the edits still fit it. */
  const checkSource = async (): Promise<boolean> => {
    const d = now.current;
    if (d.kind === "new" || d.number === null) return true;
    const since = store?.beginFetch() ?? 0;
    const r = await fetchDetails(d.number);
    if (!alive.current) return false;
    if (!r.ok) {
      // Asked before in this session: Rivhit being slow now must not block the save. The server checks again.
      if (!offline && r.err.code !== "NETWORK") return true;
      fail(r.err);
      return false;
    }
    store?.setServer(r.data.quote, since);
    setOffline(false);
    setQuote(r.data.quote);
    const q = r.data.quote.quote;
    if (q.replaced_by || q.is_cancelled || q.made_by || r.data.correctable?.ok !== true) { onReload(); return false; }
    if (q.details_hash !== now.current.base_hash) { goStep(rebaseStep(now.current, r.data.quote)); return false; }
    return true;
  };

  /** The server's copy after a version conflict. True = it was ours: try again. */
  const settle = async (): Promise<boolean> => {
    const g = await fetchCorrection(now.current.id);
    if (!alive.current) return false;
    if (!g.ok) { fail(g.err); return false; }
    if (whyNotEditable(g.data, user.id, can)) { onReload(); return false; }
    const server = fromServer(g.data, g.data.source_changed ? null : quote);
    const known = contentOf(server);
    const d = now.current;
    if (known === contentOf(d) || known === d.saved || d.sent.includes(known)) {
      put({ ...d, version: server.version, status: server.status, server_hash: server.server_hash, saved: known });
      return true;
    }
    goStep({ s: "conflict", theirs: server });
    return false;
  };

  const handle = async (e: QuoteError, again: () => Promise<boolean>, mayRetry: boolean): Promise<boolean> => {
    if (e.code === "QUOTE_CONFLICT" && mayRetry) return (await settle()) ? again() : false;
    if (e.code === "QUOTE_SOURCE_CHANGED") {
      if (await checkSource() && alive.current) setMsg({ tone: "bad", text: quoteErrorText(e) });
      return false;
    }
    if (REOPEN_CODES.includes(e.code)) { onReload(); return false; }
    if (e.code === "QUOTE_NO_CHANGE") {
      setMsg({ tone: "warn", text: now.current.version > 0 ? "אין הבדל מההצעה ברווחית. אם אין מה לתקן, אפשר לבטל את התיקון." : quoteErrorText(e) });
      return false;
    }
    if (e.code === "QUOTE_PRICE_MISSING" || e.code === "QUOTE_PRICE_FORBIDDEN") {
      const l = now.current.lines.find((x) => String(x.item_id) === e.value);
      setMsg({ tone: "bad", text: `${quoteErrorText(e)}${l ? ` הפריט: ${l.description}` : ""}` });
      return false;
    }
    fail(e);
    return false;
  };

  /** Save this exact content. The draft remembers it before it leaves. */
  const push = async (mayRetry = true): Promise<boolean> => {
    const d = now.current;
    const content = contentOf(d);
    const lines = clientLines(d);
    put({ ...d, sent: [...d.sent.filter((x) => x !== content), content].slice(-6) });
    const refused = (e: QuoteError) => {
      // A clear "no" means the server does not hold it. A lost answer means it may.
      if (!e.retryable && e.code !== "QUOTE_CONFLICT") put({ ...now.current, sent: now.current.sent.filter((x) => x !== content) });
      return handle(e, () => push(false), mayRetry);
    };
    let version = d.version;
    if (version > 0 && d.kind === "correction" && d.server_hash !== d.base_hash) {
      const b = await rebaseCorrection(d.id, lines, d.base_hash!, version, ownComments(d));
      if (!alive.current) return false;
      if (!b.ok) return refused(b.err);
      version = b.data.version;
      put({ ...now.current, version, status: b.data.status, server_hash: d.base_hash });
    }
    const r = await saveCorrection({
      id: d.id, kind: d.kind, source_number: d.number, customer_id: d.customer?.rivhit_id ?? null, lines, comments: ownComments(d), reason: normText(d.reason) || null, base_hash: d.base_hash, expected_version: version,
    });
    if (!alive.current) return false;
    if (!r.ok) return refused(r.err);
    put({ ...now.current, version: r.data.version, status: r.data.status, server_hash: d.base_hash, saved: content, sent: [] });
    return true;
  };
  /** Whoever goes on while it is being saved is not finished: it is saved once more. */
  const pushAll = async (): Promise<boolean> => {
    while (await push()) if (!isDirty(now.current)) return true;
    return false;
  };

  const problem = (): string | null => {
    const d = now.current;
    if (d.kind === "new" && !d.customer) return "בחרו לקוח.";
    if (badNow.current.size) return "יש כמות או מחיר לא תקינים. תקנו את השדות המסומנים באדום.";
    if (!d.lines.length) return isNew ? "הוסיפו לפחות פריט אחד." : "אי אפשר לשלוח הצעה בלי פריטים. החזירו לפחות שורה אחת.";
    if (d.lines.length > MAX_LINES) return `אפשר עד ${MAX_LINES} שורות בהצעה.`;
    if ((ownComments(d)?.length ?? 0) > 500) return "ההערות ארוכות מדי (עד 500 תווים).";
    if (hasEmoji(ownComments(d)) && !hasEmoji(d.src_comments)) return "אי אפשר להשתמש באימוג׳י בהערות. מחקו אותו ונסו שוב.";
    return null;
  };
  const run = async (what: typeof busy, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(what);
    setMsg(null);
    try { await fn(); } finally { if (alive.current) setBusy(""); }
  };
  const saveOnly = () => run("save", async () => {
    const p = problem();
    if (p) { setMsg({ tone: "bad", text: p }); return; }
    if (await pushAll() && alive.current) setMsg({ tone: "ok", text: `נשמר. אפשר להמשיך גם אחר כך, מ"התיקונים שלי".` });
  });
  /** Nothing is missing and nothing is on its way. What is not true is said. */
  const mayGoOn = (): boolean => {
    const wait = looking.current > 0;
    const p = wait ? "עוד מחפשים מוצר שסרקתם. חכו רגע ולחצו שוב."
      : asking.current ? `המוצר שסרקתם עוד לא נוסף, כי הקוד שייך לכמה מוצרים. בחרו אחד, או לחצו "ביטול".` : problem();
    if (p) {
      setMsg({ tone: wait ? "warn" : "bad", text: p });
      // At the top: lower down, the bar at the bottom covers it on a small phone. Twice: the lines above get their real height only now.
      const at = document.querySelector("[data-bad]"), show = () => at?.scrollIntoView({ block: "start" });
      show();
      requestAnimationFrame(show);
    }
    return !p;
  };
  const showReview = async (warn?: string) => {
    const g = await fetchCorrection(now.current.id);
    if (!alive.current) return;
    if (!g.ok) { fail(g.err); return; }
    if (g.data.source_changed) { await checkSource(); return; }
    // He went on meanwhile. It would not be in what he is about to send, and after the sending it would be gone from the phone too.
    if (!mayGoOn()) return;
    if (isDirty(now.current)) { if (await pushAll()) await showReview(warn); return; }
    put({ ...now.current, products: { ...now.current.products, ...pickProducts(now.current.lines, g.data.products) } });
    goStep({ s: "review", g: g.data });
    if (warn) setMsg({ tone: "warn", text: warn });
  };
  const toReview = () => run("review", async () => {
    if (!mayGoOn() || !(await checkSource())) return;
    if (await pushAll()) await showReview();
  });
  const byHimself = (missing: boolean, allowed: boolean) => can.approve && !missing && allowed && !!sending?.writes_enabled && !sending.env_off;
  const submit = () => run("submit", async () => {
    const r = await submitCorrection(now.current.id, now.current.version);
    if (!alive.current) return;
    if (r.ok) {
      closed.current = true;
      writeDraft(storageKey, null);
      onFinished();
      const c = step.s === "review" ? step.g.correction : null, allowed = c?.customer_allowed !== false, missing = !!c?.lines.some((l) => l.price_source === "missing");
      // Whoever approves has just looked at all of it: his own is approved with the same press. Without an answer it waits for him as before.
      const own = byHimself(missing, allowed) && r.data.status === "submitted" ? await approveCorrection(now.current.id, r.data.version) : null;
      if (!alive.current) return;
      goStep({ s: "done", status: own?.ok ? own.data.status : r.data.status, allowed, missing });
      return;
    }
    if (r.err.code === "QUOTE_PRICES_CHANGED") {
      if (await push()) await showReview("מחיר במחירון השתנה מאז השמירה. המחירים עודכנו. בדקו שוב לפני השליחה.");
      return;
    }
    // Never submitted again by itself: the user has not seen that content.
    await handle(r.err, async () => { await showReview("התיקון התעדכן בשרת. בדקו שוב לפני השליחה."); return false; }, true);
  });
  const cancelAll = () => run("cancel", async () => {
    const d = now.current;
    if (!window.confirm(isNew ? "לבטל את ההצעה החדשה ולמחוק את מה שהכנתם?" : "לבטל את התיקון ולמחוק את השינויים?")) return;
    if (d.version > 0 || d.sent.length) {
      const g = await fetchCorrection(d.id);
      if (!alive.current) return;
      if (!g.ok && g.err.code !== "QUOTE_NOT_FOUND") { fail(g.err); return; }
      if (g.ok && g.data.correction.status !== "cancelled") {
        const r = await cancelCorrection(d.id, g.data.correction.version);
        if (!alive.current) return;
        if (!r.ok) { fail(r.err); return; }
      }
    }
    closed.current = true;
    writeDraft(storageKey, null);
    onFinished();
    if (isNew) { navigate({ view: "new" }); onReload(); } else navigate(back.to);
  });

  if (step.s === "done") return <Done kind={draft.kind} id={draft.id} number={draft.number} status={step.status} allowed={step.allowed} missing={step.missing} canApprove={can.approve} off={sending && (!sending.writes_enabled || sending.env_off)} navigate={navigate} onReload={onReload} />;
  const alert = msg && <div role={msg.tone === "bad" ? "alert" : "status"} data-testid="q-edit-msg" style={{ ...toneBox(msg.tone), fontWeight: 700 }}>{msg.text}</div>;

  if (step.s === "conflict") {
    const { theirs } = step;
    const choose = (d: Draft) => {
      put(d);
      if (d.kind === "correction" && quote && quote.quote.details_hash && quote.quote.details_hash !== d.base_hash) goStep(rebaseStep(d, quote)); else goStep({ s: "edit" });
    };
    return (
      <div style={stack("0.75rem")} data-testid="q-draft-conflict">
        <Notice tone="warn" alert>התיקון נשמר גם ממקום אחר (מכשיר אחר או מנהל), והוא שונה ממה שיש כאן. בחרו עם מה להמשיך.</Notice>
        <Side title="מה שיש במכשיר הזה" d={draft} label="להמשיך עם שלי" testId="q-keep-mine" onChoose={() => choose(keepMine(draft, theirs))} />
        <Side title="מה שנשמר מהמקום האחר" d={theirs} label="להמשיך עם מה שנשמר שם" testId="q-keep-theirs" onChoose={() => choose(theirs)} />
      </div>
    );
  }

  if (step.s === "rebase") {
    const lines = step.lines;
    return (
      <div style={stack("0.75rem")} data-testid="q-rebase">
        <Notice tone="warn" alert>ההצעה השתנתה ברווחית מאז שהתחלתם לתקן. העברנו את השינויים שלכם להצעה המעודכנת. בדקו מה עבר.</Notice>
        <UnmatchedList list={step.unmatched} />
        <h2 style={h2}>מה עבר</h2>
        <DiffTable kind="correction" base={step.quote.lines ?? []} lines={lines} products={draft.products} />
        <button type="button" data-testid="q-rebase-accept" onClick={() => {
          const q = step.quote;
          put({ ...now.current, base_hash: q.quote.details_hash, base_lines: q.lines ?? [], src_comments: sourceComments(q), lines: withKeys(lines), left: step.unmatched });
          setQuote(q);
          goStep({ s: "edit" });
        }} style={bigBtn()}>להמשיך עם ההצעה המעודכנת</button>
        <div style={row}><button type="button" onClick={() => void cancelAll()} disabled={!!busy} style={smallBtn}>ביטול התיקון</button></div>
        {alert}
      </div>
    );
  }

  if (step.s === "review") {
    const { g } = step;
    const c = g.correction;
    const missing = c.lines.some((l) => l.price_source === "missing");
    // Whoever may set a price sets it now. A worker hands it to a manager, who cannot approve without a price.
    const blocked = missing && can.prices;
    const direct = (sending?.approval_required === false && !missing) || byHimself(missing, c.customer_allowed !== false);
    return (
      <div style={stack("0.75rem")} data-testid="q-review" onClickCapture={answered.onClickCapture}>
        <h2 style={h2}>{isNew ? `בדיקה לפני שליחה: ${c.customer_name ?? ""}` : "בדיקה לפני שליחה"}</h2>
        <ReviewWarnings customer={g.customer} duplicateOf={g.duplicate_of} lines={c.lines} canPrice={can.prices} onOpenDuplicate={can.approve && g.duplicate_of ? () => navigate({ view: "approvals", c: g.duplicate_of }) : undefined} />
        <DiffTable kind={c.kind} base={g.base_lines ?? []} lines={c.lines} products={g.products} />
        <CommentsDiff kind={c.kind} before={isNew ? null : draft.src_comments} after={c.comments} />
        {c.reason && <p style={muted}>{isNew ? "הערה למנהל" : "סיבת התיקון"}: {c.reason}</p>}
        {lostTo && <Notice tone="bad" alert testId="q-lock-lost">ההצעה בעריכה עכשיו אצל {lostTo}. אפשר יהיה לשלוח אחרי שיסיימו.</Notice>}
        {store && !isNew && <TakenOrBack store={store} canPick={can.pick} draft={draft} lines={c.lines} onOpen={setUnanswered} />}
        {alert}
        <button type="button" data-testid="q-submit" disabled={!!busy || blocked || !!lostTo || unanswered} onClick={() => void submit()} style={bigBtn(!!busy || blocked || !!lostTo || unanswered)}>
          {busy === "submit" ? "שולח…" : c.status === "submitted" && !direct ? "שמירה והשארה לאישור" : missing && !can.prices ? "שליחה למנהל, שיקבע מחיר" : direct ? "שליחה לרווחית" : "שליחה לאישור"}
        </button>
        <button type="button" data-testid="q-back-to-edit" disabled={!!busy} onClick={() => goStep({ s: "edit" })} style={{ ...smallBtn, minHeight: 50 }}>חזרה לעריכה</button>
      </div>
    );
  }

  return (
    <EditStep draft={draft} latest={latest} put={edit} quote={quote} store={store} can={can} bad={bad} wrong={wrong} onLook={onLook} onAsk={onAsk} busy={busy} isNew={isNew} locked={lostTo} head={(
      <>
        {lostTo && <Notice tone="bad" alert testId="q-lock-lost">ההצעה בעריכה עכשיו אצל {lostTo}. השינויים שלכם שמורים במכשיר, ואפשר יהיה לשמור אחרי שיסיימו.</Notice>}
        {offline && <Notice tone="warn" testId="q-offline">אין חיבור. אפשר לערוך את העותק השמור, והשינויים נשמרים במכשיר. לפני השליחה נבדוק מול רווחית.</Notice>}
        {opened.silent && !offline && <Notice tone="warn" testId="q-silent">רווחית לא עונה עכשיו. עובדים כרגיל על העותק ששמור אצלנו, והתיקון ייצא לבד כשהיא תחזור.</Notice>}
        {unsaved && <Notice tone="bad" alert>הדפדפן לא שומר טיוטות במכשיר. אל תסגרו את הדף לפני ששמרתם.</Notice>}
        {resetPrices && <Notice tone="warn" testId="q-price-reset">מנהל קבע כאן מחיר מיוחד. שמירה שלכם תחזיר את המחיר הרגיל.</Notice>}
        {opened.correction?.reject_reason && <Notice tone="warn">הוחזר לתיקון. הסיבה: {opened.correction.reject_reason}</Notice>}
        {opened.correction && opened.correction.created_by !== user.id && <Notice tone="info">אתם עורכים תיקון של {opened.correction.created_name || "עובד אחר"}. <CorrectionPill status={opened.correction.status} /></Notice>}
        <DroppedMarks marks={opened.dropped} products={quote?.products ?? {}} />
        <UnmatchedList list={draft.left} />
      </>
    )} foot={(
      <>
        {alert}
        <button type="button" data-testid="q-to-review" disabled={!!busy || !!lostTo} onClick={() => void toReview()} style={{ ...bigBtn(!!busy || !!lostTo), minHeight: 50 }}>{busy === "review" ? "שומר ובודק…" : "המשך לבדיקה ושליחה"}</button>
      </>
    )} below={(
      <div style={row}>
        <button type="button" data-testid="q-save-draft" disabled={!!busy || !!lostTo} onClick={() => void saveOnly()} style={smallBtn}>{busy === "save" ? "שומר…" : "שמירת טיוטה"}</button>
        {(draft.version > 0 || !isUntouched(draft)) && <button type="button" data-testid="q-cancel-draft" disabled={!!busy} onClick={() => void cancelAll()} style={smallBtn}>{isNew ? "ביטול ההצעה החדשה" : "ביטול התיקון"}</button>}
        {isNew && draft.version > 0 && !isDirty(draft) && <button type="button" onClick={() => { closed.current = true; writeDraft(storageKey, null); navigate({ view: "new" }); onReload(); }} style={smallBtn}>להתחיל הצעה אחרת</button>}
        <button type="button" onClick={() => navigate(back.to)} style={smallBtn}>{back.label}</button>
      </div>
    )} />
  );
}

/** One of the two versions the user chooses between. */
function Side({ title, d, label, testId, onChoose }: { title: string; d: Draft; label: string; testId: string; onChoose: () => void }) {
  const t = diffLines(d.base_lines, d.lines, d.products);
  return (
    <section aria-label={title} style={{ ...card, padding: "0.8rem", ...stack("0.5rem") }}>
      <h2 style={h2}>{title}</h2>
      <span style={muted}>{d.kind === "new" ? countHe(t.changes.length, "פריט אחד", "פריטים") : countHe(t.changes.length, "שורה אחת ששונתה", "שורות ששונו")} · סה״כ {ils(t.new_total)}</span>
      <details><summary style={{ ...muted, minHeight: 44, lineHeight: "44px", cursor: "pointer", fontWeight: 700 }}>לפירוט</summary><DiffTable kind={d.kind} base={d.base_lines} lines={d.lines} products={d.products} /></details>
      <button type="button" data-testid={testId} onClick={onChoose} style={{ ...smallBtn, minHeight: 50 }}>{label}</button>
    </section>
  );
}

function Done({ kind, id, number, status, allowed, missing, canApprove, off, navigate, onReload }: {
  kind: Draft["kind"]; id: string; number: number | null; status: CorrectionStatus; allowed: boolean; missing: boolean; canApprove: boolean;
  /** null = nobody knows now whether the sending is on. */
  off: boolean | null; navigate: ViewProps["navigate"]; onReload: () => void;
}) {
  const isNew = kind === "new";
  const goes = isNew ? "היא תעבור" : "השינוי יעבור";
  // His own, approved with the same press: it goes to Rivhit while he looks, and he sees the new number.
  const goesNow = canApprove && status === "approved" && off === false && allowed;
  const [sent, setSent] = useState<Awaited<ReturnType<typeof sendCorrection>> | null>(null);
  const asked = useRef(false);
  useEffect(() => { if (!goesNow || asked.current) return; asked.current = true; void sendCorrection(id).then(setSent); }, [goesNow, id]);
  if (goesNow) {
    const a = sent?.ok ? sent.data : null, done = a?.status === "done", bad = a?.status === "failed" || a?.status === "needs_attention";
    return (
      <div style={stack("0.75rem")} data-testid="q-done">
        <Notice tone={done ? "ok" : bad ? "bad" : sent ? "warn" : "info"} testId="q-done-sent">
          <strong>{!sent ? "שולח לרווחית…" : done ? (isNew ? `✓ הצעה ${a.new_number} יצאה ברווחית.` : `✓ ההצעה שונתה. המספר החדש ברווחית: ${a.new_number}.`) : bad ? "זה לא עבר לרווחית כמו שצריך." : "השמירה הצליחה, והשליחה לרווחית עוד בדרך."}</strong>{" "}
          {!sent ? "זה לוקח כמה שניות." : done ? (isNew ? "" : `הצעה ${number} הישנה בוטלה.`) : bad ? "פתחו את המעקב כדי לראות מה קרה." : "היא ממשיכה לבד, גם אם יוצאים מהמסך."}
        </Notice>
        <div style={row}>
          {done && a.new_number && <button type="button" onClick={() => navigate({ q: a.new_number })} style={smallBtn}>להצעה {a.new_number}</button>}
          {!done && <button type="button" onClick={() => navigate({ view: "approvals", c: id })} style={smallBtn}>למעקב</button>}
          {sent && !done && !bad && <Link href={`/admin/print/?correction=${id}`} prefetch={false} data-testid="q-print-now" style={{ ...smallBtn, textDecoration: "none" }}>🖨 להדפיס בינתיים</Link>}
          {isNew && <button type="button" onClick={() => { navigate({ view: "new" }); onReload(); }} style={smallBtn}>הצעה חדשה נוספת</button>}
          <button type="button" onClick={() => navigate({})} style={smallBtn}>לרשימת ההצעות</button>
        </div>
      </div>
    );
  }
  return (
    <div style={stack("0.75rem")} data-testid="q-done">
      <Notice tone="ok">
        <strong>✓ {isNew ? `ההצעה החדשה ${status === "approved" ? "נשמרה" : "נשלחה לאישור"}` : `התיקון להצעה ${number} ${status === "approved" ? "נשמר" : "נשלח לאישור"}`}.</strong>{" "}
        {status !== "approved" ? (missing ? `חסר מחיר לפריט שנוסף. המנהל יקבע אותו ויאשר, ואז ${goes} לרווחית.` : `אחרי שמנהל יאשר, ${goes} לרווחית.`)
          : off ? `השליחה לרווחית כבויה עכשיו, ${isNew ? "והיא ממתינה" : "והוא ממתין"}.` : allowed ? `${goes} לרווחית בדקות הקרובות${off === null ? ", אם השליחה דולקת" : ""}.` : ""}
      </Notice>
      {status === "approved" && !off && !allowed && <Notice tone="warn" testId="q-not-allowed">{notAllowedText(isNew)}</Notice>}
      <div style={row}>
        {canApprove && <button type="button" onClick={() => navigate({ view: "approvals", c: id })} style={smallBtn}>{status === "approved" ? "למעקב" : "לאישור עכשיו"}</button>}
        {number !== null && <button type="button" onClick={() => navigate({ q: number })} style={smallBtn}>להצעה {number}</button>}
        {kind === "new" && <button type="button" onClick={() => { navigate({ view: "new" }); onReload(); }} style={smallBtn}>הצעה חדשה נוספת</button>}
        <button type="button" onClick={() => navigate({ view: "mine" })} style={smallBtn}>לתיקונים שלי</button>
        <button type="button" onClick={() => navigate({})} style={smallBtn}>לרשימת ההצעות</button>
      </div>
    </div>
  );
}

// ------------------------------------------------------ the editing screen --

const CSS = `
.kt-q-eline{content-visibility:auto;contain-intrinsic-size:auto 150px}
.kt-q-scan #inv-scan-help{display:none}
li [data-bad]{scroll-margin-top:4.5rem}
.kt-q-ebar{position:sticky;bottom:0;z-index:55}
@media (max-height:480px){.kt-q-ebar{position:static}.kt-q-said{position:fixed;inset-inline:8px;bottom:8px;z-index:56;background:#fff;border-radius:12px;box-shadow:0 0 0 6px #fff}}
`;

type RowActions = {
  qty: (k: string, q: number) => void;
  price: (k: string, p: number | null) => void;
  remove: (k: string) => void;
  restore: (line: number) => void;
  /** A field (`id`) turned red, or it is not red any more. */
  bad: (id: string, is: boolean) => void;
  scan: (code: string) => void;
  missed: () => void;
};

function EditStep({ draft, latest, put, quote, store, can, bad, wrong, onLook, onAsk, busy, isNew, locked, head, foot, below }: {
  draft: Draft; latest: () => Draft; put: (d: Draft) => void; quote: QuoteGet | null; store: PickStore | null; can: QuoteAccess;
  bad: ReadonlySet<string>; wrong: RowActions["bad"]; onLook: (n: 1 | -1) => void; onAsk: (is: boolean) => void;
  busy: string; isNew: boolean; locked: string | null; head: ReactNode; foot: ReactNode; below: ReactNode;
}) {
  const [said, setSaid] = useState<Said | null>(null);
  /** Codes of several products, in the order in which they came. He is asked about the first one. */
  const [several, setSeveral] = useState<{ code: string; rows: ProductInfo[]; n: number }[]>([]);
  const unanswered = several.length > 0;
  useEffect(() => { onAsk(unanswered); return () => onAsk(false); }, [unanswered, onAsk]);
  /** The product is already in the quote. We went to its line; or did the user want another one? */
  const [ask, setAsk] = useState<{ p: ProductInfo; line: number; removed: boolean } | null>(null);
  /** The line a scan led to. */
  const [hot, setHot] = useState<string | null>(null);
  /** An added product that was just taken out, and where it stood. */
  const [gone, setGone] = useState<{ l: DraftLine; at: number } | null>(null);
  const [undo, setUndo] = useState<DraftLine[] | null>(null);
  const [find, setFind] = useState("");
  const [onlyChanged, setOnlyChanged] = useState(false);
  /** The line he changed last. In "only what I changed" it stays until the next one: with 12 in the quote, it would be gone at the
   *  12 of "120", and with it the 0; and the second tap on "+" would fall on another line. */
  const [kept, setKept] = useState<string | null>(null);
  const known = useMemo(() => ({ ...(quote?.products ?? {}), ...draft.products }), [quote, draft.products]);
  const guard = useTapGuard(`${draft.lines.map((l) => l.k).join()}|${several.map((x) => `${x.code}*${x.n}`).join()}|${onlyChanged}`);
  const { moved } = guard;
  /** The answer to a scan. The buttons under the answer before it were about another product. */
  const say = useCallback((m: Said) => { setAsk(null); setSaid(m); }, []);
  const missed = useCallback(() => { feedback("bad"); say({ tone: "bad", text: SCAN_MISSED }); }, [say]);

  const goTo = useCallback((k: string) => {
    setFind("");
    setOnlyChanged(false);
    setHot(k);
    requestAnimationFrame(() => {
      // Right under the site header: lower down, the bar at the bottom would cover its quantity.
      const el = document.getElementById(`q-e-${k}`);
      moved();
      el?.scrollIntoView({ block: "start" });
      // The lines above get their real height only now.
      requestAnimationFrame(() => { moved(); el?.scrollIntoView({ block: "start" }); });
    });
  }, [moved]);

  const setLines = useCallback((lines: DraftLine[], more: Partial<Draft> = {}) => { setUndo(null); setGone(null); put({ ...latest(), ...more, lines }); }, [latest, put]);
  const addNew = useCallback((p: ProductInfo, n = 1) => {
    const d = latest();
    if (d.lines.length >= MAX_LINES) { feedback("bad"); setSaid({ tone: "bad", text: `אפשר עד ${MAX_LINES} שורות בהצעה.` }); return; }
    const l: DraftLine = { ...productToEdit(p, n), k: `a${newUuid()}` };
    setLines([...d.lines, l], { products: { ...d.products, [String(p.rivhit_id)]: p } });
    feedback("done");
    setSaid({ tone: "ok", text: `✓ נוסף: ${p.name}, כמות ${n}` });
  }, [latest, setLines]);
  const onPick = useCallback((p: ProductInfo, by: "scan" | "tap", n = 1) => {
    setAsk(null);
    const d = latest();
    const added = d.lines.find((l) => l.src_line === null && l.item_id === p.rivhit_id);
    if (added) {
      if (by === "scan") {
        const q = Math.min(round2(added.quantity + n), 1_000_000);
        setLines(d.lines.map((l) => (l.k === added.k ? { ...l, quantity: q } : l)));
        feedback("ok");
        setSaid({ tone: "ok", text: `✓ ${p.name}: כמות ${formatQty(q)}` });
      } else { setSaid({ tone: "warn", text: `${p.name} כבר נוסף. שנו את הכמות בשורה.` }); goTo(added.k); }
      return;
    }
    const src = d.base_lines.filter((b) => b.item_id === p.rivhit_id);
    if (src.length) {
      const there = src.filter((b) => d.lines.some((l) => l.src_line === b.line));
      feedback("bad");
      setSaid({
        tone: "warn", text: !there.length ? `${p.name} היה בהצעה והסרתם אותו.`
          : there.length === 1 ? `${p.name} כבר בהצעה, בשורה ${there[0].line}. תקנו שם את הכמות.` : `${p.name} כבר בהצעה, בשורות ${there.map((b) => b.line).join(", ")}. תקנו שם את הכמות.`,
      });
      const { line } = there[0] ?? src[0];
      setAsk({ p, line, removed: !there.length });
      // He scans it in order to correct it.
      goTo(`s${line}`);
      return;
    }
    addNew(p, n);
  }, [latest, setLines, addNew, goTo]);
  const scan = useProductScan({
    known, onPick, say, onLook,
    onSeveral: (code, rows) => { setSeveral((s) => (s.some((x) => x.code === code) ? s.map((x) => (x.code === code ? { code, rows, n: x.n + 1 } : x)) : [...s, { code, rows, n: 1 }])); requestAnimationFrame(() => document.getElementById("q-add-item")?.scrollIntoView({ block: "start" })); },
  });

  const actions = useMemo<RowActions>(() => {
    // What the last scan said is over once the user changes something himself.
    const quiet = () => { setSaid(null); setAsk(null); };
    const edit = (k: string, patch: Partial<EditLine>) => { quiet(); setKept(k); setLines(latest().lines.map((l) => (l.k === k ? { ...l, ...patch } : l))); };
    return {
      qty: (k, quantity) => edit(k, { quantity }),
      price: (k, price_nis) => edit(k, { price_nis }),
      remove: (k) => {
        quiet();
        const at = latest().lines.findIndex((l) => l.k === k);
        const l = latest().lines[at];
        if (!l) return;
        setLines(latest().lines.filter((x) => x.k !== k));
        // A line of the quote stays on the screen, crossed out. An added one would be gone without a trace.
        if (l.src_line === null) setGone({ l, at });
      },
      restore: (line) => {
        quiet();
        const d = latest();
        const b = d.base_lines.find((x) => x.line === line);
        if (b && !d.lines.some((l) => l.src_line === line)) { setKept(`s${line}`); setLines([...d.lines, ...withKeys(baseToEdit([b]))]); }
      },
      bad: wrong,
      scan,
      missed,
    };
  }, [latest, setLines, wrong, scan, missed]);

  const byLine = useMemo(() => new Map(draft.lines.filter((l) => l.src_line !== null).map((l) => [l.src_line as number, l])), [draft.lines]);
  const added = useMemo(() => draft.lines.filter((l) => l.src_line === null).reverse(), [draft.lines]); // the newest on top, near the scanner
  const diff = useMemo(() => diffLines(draft.base_lines, draft.lines, draft.products), [draft.base_lines, draft.lines, draft.products]);
  const changed = useMemo(() => new Set(diff.changes.map((c) => c.src_line)), [diff]);
  const words = normalizeHe(find).split(" ").filter(Boolean);
  const shown = draft.base_lines.filter((b) => {
    // Hidden, it would forget what was typed, and nothing could be sent because of a red field that nobody sees.
    if (bad.has(`s${b.line}:q`) || bad.has(`s${b.line}:p`)) return true;
    if (onlyChanged && !changed.has(b.line) && kept !== `s${b.line}`) return false;
    if (!words.length) return true;
    const p = known[String(b.item_id)];
    const h = normalizeHe([b.description, b.catalog_number, p?.sku, p?.barcode].filter(Boolean).join(" "));
    return words.every((w) => h.includes(w));
  });
  const missing = diff.changes.some((c) => c.missing_price);
  const commentsScan = useNoteScan({ getValue: () => latest().comments ?? latest().src_comments, setValue: (v) => put({ ...latest(), comments: v }), onScan: scan });
  const reasonScan = useNoteScan({ getValue: () => latest().reason, setValue: (v) => put({ ...latest(), reason: v }), onScan: scan });

  return (
    <div style={stack("0.75rem")} data-testid="q-editor" onClickCapture={guard.onClickCapture}>
      <style>{CSS}</style>
      {!isNew && quote && (
        <div style={{ ...card, padding: "0.75rem 0.85rem", ...stack("0.2rem") }}>
          <strong style={{ fontFamily: tokens.rubik, color: tokens.text, overflowWrap: "anywhere" }}>{quote.quote.customer_name || "ללא שם"}</strong>
          <span style={muted}>{formatQuoteDate(quote.quote.doc_date)} · {countHe(draft.base_lines.filter(isItemLine).length, "שורה אחת", "שורות")} · {ils(diff.old_total)}</span>
        </div>
      )}
      {head}
      {isNew && (
        <section aria-label="לקוח" style={{ ...card, padding: "0.8rem", ...stack("0.5rem") }}>
          {draft.customer ? (
            <>
              <strong data-testid="q-customer" style={{ fontFamily: tokens.rubik, color: tokens.text, overflowWrap: "anywhere" }}>{draft.customer.name}</strong>
              <span style={muted}>{[draft.customer.city, `לקוח ${draft.customer.rivhit_id}`].filter(Boolean).join(" · ")}</span>
              <CustomerTermsPills c={draft.customer} />
              {draft.version === 0 && !draft.sent.length
                ? <button type="button" onClick={() => put({ ...latest(), customer: null })} style={{ ...smallBtn, justifySelf: "start" }}>החלפת לקוח</button>
                : <span style={muted}>כדי להחליף לקוח צריך לבטל ולהתחיל הצעה חדשה.</span>}
            </>
          ) : <CustomerPicker onPick={(c) => put({ ...latest(), customer: c })} label="1. בחרו לקוח" />}
        </section>
      )}

      <section id="q-add-item" aria-label="הוספת פריט" style={{ ...card, padding: "0.8rem", ...stack("0.6rem") }}>
        <h2 style={h2}>{isNew ? "2. הוסיפו פריטים" : "הוספת פריט"}</h2>
        <ProductPicker scan={scan} missed={missed} several={several[0] ?? null} onClearSeveral={() => setSeveral((s) => s.slice(1))} onPick={onPick} />
        {added.length > 0 && (
          <ul data-testid="q-added" aria-label="פריטים שנוספו" style={{ ...stack("0.5rem"), margin: 0, padding: 0 }}>
            {added.map((l) => <EditRow key={l.k} l={l} base={undefined} hot={hot === l.k} product={known[String(l.item_id)]} price={l.price_nis ?? serverPrice(l, draft.base_lines, draft.products)} canPrice={can.prices} isChanged={false} actions={actions} />)}
          </ul>
        )}
        {added.length > 0 && !isNew && <p style={muted}>פריט שנוסף הוא במחיר המחירון הכללי. המחיר הסופי נקבע בשמירה.</p>}
      </section>

      {!isNew && (
        <section aria-label="שורות ההצעה" style={stack("0.55rem")}>
          <h2 style={h2}>שורות ההצעה</h2>
          {store && <Picking store={store} draft={draft} undo={undo} moved={moved} onApply={(lines, prev) => { put({ ...latest(), lines }); setSaid(null); setAsk(null); setGone(null); setUndo(prev); }} onUndo={() => { if (undo) setLines(undo); }} />}
          <input type="search" data-testid="q-find-line" aria-label="חיפוש שורה בהצעה" value={find} onChange={(e) => setFind(e.target.value)} placeholder="חיפוש שורה לפי שם או קוד" autoComplete="off" style={field} />
          <button type="button" aria-pressed={onlyChanged} onClick={() => { setKept(null); setOnlyChanged(!onlyChanged); }} style={{ ...choiceBtn(onlyChanged), minHeight: 44 }}>{onlyChanged ? "להציג את כל השורות" : "רק מה ששיניתי"}</button>
          <ul data-testid="q-edit-lines" style={{ ...stack("0.5rem"), margin: 0, padding: 0 }}>
            {shown.map((b) => {
              const l = byLine.get(b.line);
              return <EditRow key={b.line} l={l} base={b} hot={hot === `s${b.line}`} product={known[String(b.item_id)]} price={l?.price_nis ?? b.price_nis} canPrice={can.prices} isChanged={changed.has(b.line)} actions={actions} />;
            })}
          </ul>
          {!shown.length && <p role="status" style={muted}>{onlyChanged && !words.length ? "עוד לא שיניתם שורות." : "לא נמצאה שורה כזאת."}</p>}
        </section>
      )}

      <section aria-label="הערות" style={{ ...card, padding: "0.8rem", ...stack("0.6rem") }}>
        <label style={labelStyle}>הערות על ההצעה (הלקוח רואה אותן)
          <textarea data-testid="q-comments" rows={3} maxLength={500} value={draft.comments ?? draft.src_comments} onChange={(e) => put({ ...latest(), comments: e.target.value })} onKeyDown={commentsScan} style={{ ...field, resize: "vertical" }} />
        </label>
        <label style={labelStyle}>{isNew ? "הערה למנהל (לא חובה)" : "סיבת התיקון (לא חובה, רק המנהל רואה)"}
          <input data-testid="q-reason" value={draft.reason} maxLength={500} onChange={(e) => put({ ...latest(), reason: e.target.value })} onKeyDown={reasonScan} autoComplete="off" style={field} />
        </label>
      </section>
      {below}

      <div className="kt-q-ebar" style={{ background: "#fff", border: `1px solid ${tokens.border}`, borderRadius: 14, padding: "0.55rem 0.6rem", boxShadow: "0 -6px 16px rgba(26,23,48,0.12)", ...stack("0.4rem") }}>
        {/* Always on the screen, wherever the page is scrolled to: the answer to the last scan, and what can be done about it. */}
        {(said || gone) && (
          <div className="kt-q-said" style={stack("0.4rem")}>
            {said && <div role={said.tone === "bad" ? "alert" : "status"} data-testid="q-add-msg" style={{ ...toneBox(said.tone), padding: "0.45rem 0.7rem", fontWeight: 700, ...(said.tone === "bad" ? { background: TONE.bad.fg, color: "#fff" } : {}) }}>{said.text}</div>}
            {ask && (
              <div style={row} data-testid="q-already">
                {ask.removed && <button type="button" onClick={() => { actions.restore(ask.line); goTo(`s${ask.line}`); }} style={smallBtn}>להחזיר את השורה</button>}
                <button type="button" onClick={() => { const p = ask.p; setAsk(null); addNew(p); }} style={smallBtn}>להוסיף שורה חדשה</button>
              </div>
            )}
            {gone && (
              <div role="status" data-testid="q-gone" style={{ ...toneBox("neutral"), padding: "0.35rem 0.7rem", ...row, justifyContent: "space-between" }}>
                <span style={{ flex: "1 1 140px", minWidth: 0 }}>הוסר: {gone.l.description}</span>
                <button type="button" onClick={() => { const { l, at } = gone; const d = latest(); setLines([...d.lines.slice(0, at), l, ...d.lines.slice(at)]); }} style={smallBtn}>ביטול ההסרה</button>
              </div>
            )}
          </div>
        )}
        <div data-testid="q-edit-total" aria-live="off" style={{ ...row, justifyContent: "space-between", fontFamily: tokens.rubik, color: tokens.text }}>
          <span style={muted}>{isNew ? (draft.lines.length === 1 ? "פריט אחד" : `${draft.lines.length} פריטים`) : diff.changes.length === 1 ? "שינוי אחד" : diff.changes.length ? `${diff.changes.length} שינויים` : "אין שינויים בפריטים"}</span>
          <span>{!isNew && toCents(diff.old_total) !== toCents(diff.new_total) && <><s style={muted}>{ils(diff.old_total)}</s> ← </>}<strong>{ils(diff.new_total)}</strong></span>
        </div>
        {missing && <span style={{ ...muted, color: TONE.bad.fg }}>יש פריט בלי מחיר.{can.prices ? " קבעו לו מחיר." : " אפשר להמשיך ולשלוח: המנהל יקבע לו מחיר."}</span>}
        {bad.size > 0 && <span style={{ ...muted, color: TONE.bad.fg }}>יש שורות עם ערך לא תקין.</span>}
        {foot}
        {busy === "" && locked && <span style={muted}>השמירה מחכה לשחרור ההצעה.</span>}
      </div>
    </div>
  );
}

/**
 * One scan marked 24, and here the quote goes down to 20. Did only 20 get in, or do 4 go back to the shelf? Nobody knows but he, and unasked
 * the new quote would tell the next one to put back goods that were never taken.
 */
function TakenOrBack({ store, canPick, draft, lines, onOpen }: {
  store: PickStore; canPick: boolean; draft: Draft; lines: readonly StoredLine[]; onOpen: (is: boolean) => void;
}) {
  const s = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const [back, setBack] = useState(false);
  useEffect(() => { store.setCanPick(canPick); }, [store, canPick]);
  // By product and not by line: the same one stands on two lines and is put together on one, or is removed and scanned in again.
  const over = s.data?.quote.details_hash !== draft.base_hash ? [] : [...new Set(draft.base_lines.map((b) => b.item_id))].flatMap((id) => {
    const its = draft.base_lines.flatMap((b) => {
      const v = b.item_id === id ? s.views.get(b.line) : undefined;
      return v && !v.conflict && v.picked_qty > 0 ? [{ line: b.line, was: v.picked_qty, now: Math.max(0, lines.find((x) => x.src_line === b.line && x.item_id === id)?.quantity ?? 0) }] : [];
    });
    const was = round2(its.reduce((n, x) => n + x.was, 0)), now = round2(lines.reduce((n, l) => n + (l.item_id === id ? Math.max(0, l.quantity) : 0), 0));
    return toCents(was) > toCents(now) ? [{ id, name: draft.base_lines.find((b) => b.item_id === id)!.description, was, now, its }] : [];
  });
  /** Only what is written is in the box: so many stay marked, on the lines that stay first. */
  const onlyWritten = () => {
    for (const { now, its } of over) {
      let rest = now;
      const keep = its.map((x) => { const n = Math.min(x.was, x.now, rest); rest = round2(rest - n); return n; });
      its.forEach((x, i) => {
        const more = Math.min(rest, round2(x.was - keep[i])), n = round2(keep[i] + more);
        rest = round2(rest - more);
        if (n < x.was) { if (n > 0) store.mark(x.line, "partial", n); else store.mark(x.line, "missing"); }
      });
    }
  };
  const open = canPick && over.length > 0 && !back;
  useEffect(() => { onOpen(open); return () => onOpen(false); }, [open, onOpen]);
  if (!over.length || !canPick) return null;
  return (
    <section aria-label="מה נכנס לקופסה" data-testid="q-taken" style={{ ...toneBox(back ? "neutral" : "warn"), ...stack("0.5rem") }}>
      <strong>{back ? "בהצעה החדשה ייכתב מה להחזיר למדף:" : "סומן שנכנס לקופסה יותר ממה שכתוב כאן:"}</strong>
      <ul style={{ margin: 0, paddingInlineStart: "1.1rem" }}>
        {over.map((x) => <li key={x.id} style={{ overflowWrap: "anywhere" }}>{x.name}: {back ? formatQty(round2(x.was - x.now)) : `סומנו ${formatQty(x.was)}, ${x.now ? `כאן ${formatQty(x.now)}` : "וכאן השורה הוסרה"}`}</li>)}
      </ul>
      {!back && (
        <>
          <span>מה נכנס באמת?</span>
          <div style={row}>
            <button type="button" onClick={onlyWritten} style={{ ...smallBtn, minHeight: 50 }}>רק מה שכתוב כאן</button>
            <button type="button" onClick={() => setBack(true)} style={{ ...smallBtn, minHeight: 50 }}>הכול, וצריך להחזיר למדף</button>
          </div>
        </>
      )}
    </section>
  );
}

/** Take the picked quantities into the correction. Marks that still wait on this
 *  phone count too: the worker made them. */
function Picking({ store, draft, undo, moved, onApply, onUndo }: {
  store: PickStore; draft: Draft; undo: DraftLine[] | null; /** The page is about to jump: useTapGuard. */ moved: () => void;
  onApply: (lines: DraftLine[], prev: DraftLine[]) => void; onUndo: () => void;
}) {
  const s = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const [text, setText] = useState("");
  // The answer opens where the bar at the bottom may cover it.
  const answer = useRef<HTMLDivElement | null>(null);
  useEffect(() => { if (text) { moved(); answer.current?.scrollIntoView({ block: "nearest" }); } }, [text, moved]);
  if (!s.data || s.data.quote.details_hash !== draft.base_hash) return null; // the marks belong to another version of the quote
  const marks = draft.base_lines.flatMap((b) => {
    const v = s.views.get(b.line);
    return v?.state ? [{ line: b.line, item_id: b.item_id, state: v.state, picked_qty: v.picked_qty }] : [];
  });
  const todo = marks.filter((m) => m.state !== "picked").length;
  if (!todo && !undo) return null;
  const apply = () => {
    if (s.conflicts) { setText("יש סימונים שמחכים להחלטה שלכם. פתחו את ההצעה, בחרו מה נכון, וחזרו לכאן."); return; }
    const next = applyPicking(draft.lines, marks);
    const removed = draft.lines.length - next.length;
    const by = new Map(draft.lines.map((l) => [l.k, l]));
    const less = next.filter((l) => toCents(l.quantity) !== toCents(by.get(l.k)!.quantity)).length;
    if (!removed && !less) { setText("הכמויות כבר תואמות לליקוט."); return; }
    onApply(next, draft.lines);
    setText(`${[less && (less === 1 ? "עודכנה כמות אחת" : `עודכנו ${less} כמויות`), removed && (removed === 1 ? "הוסרה שורה חסרה אחת" : `הוסרו ${removed} שורות חסרות`)].filter(Boolean).join(", ")}. שורות שלא סומנו לא השתנו.`);
  };
  return (
    <div style={stack("0.4rem")}>
      <button type="button" data-testid="q-apply-picking" onClick={apply} style={{ ...choiceBtn(false), minHeight: 50, color: tokens.accent }}>לעדכן כמויות לפי מה שלוקט ({todo})</button>
      {text && <div role="status" ref={answer} data-testid="q-apply-msg" style={{ ...toneBox("info"), ...row, scrollMargin: "110px 0 190px" }}><span style={{ flex: "1 1 160px" }}>{text}</span>{undo && <button type="button" onClick={() => { onUndo(); setText("הוחזר למה שהיה."); }} style={smallBtn}>ביטול</button>}</div>}
    </div>
  );
}

/** One line. Memoised: with 163 lines, a key press redraws only its own line. */
const EditRow = memo(function EditRow({ l, base, hot, product, price, canPrice, isChanged, actions }: {
  /** Undefined = the line was removed. */
  l: DraftLine | undefined; base: QuoteLine | undefined;
  /** The last scan led here. */
  hot: boolean;
  product: ProductInfo | undefined; price: number | null; canPrice: boolean; isChanged: boolean; actions: RowActions;
}) {
  const k = l?.k ?? `s${base!.line}`;
  const name = l?.description ?? base!.description;
  const free = !isItemLine(l ?? base!);
  const [showPrice, setShowPrice] = useState(false);
  const code = (l ?? base!).catalog_number || product?.sku || product?.barcode || "";
  const tone: Tone | null = !l ? "bad" : isChanged ? "warn" : null;
  const qtyChanged = !!l && !!base && toCents(l.quantity) !== toCents(base.quantity);
  /** An added product with no price in the catalogue. Its price field stays, also while a price is being typed into it. */
  const unpriced = !base && toCents(product?.price) <= 0;
  return (
    <li id={`q-e-${k}`} className="kt-q-eline" data-testid={base ? `q-e-${base.line}` : `q-e-added-${l!.item_id}`} data-removed={!l || undefined} data-changed={isChanged || undefined}
      style={{ listStyle: "none", border: `1px solid ${hot ? tokens.accent : tone ? TONE[tone].line : tokens.border}`, background: tone ? TONE[tone].bg : "#fff", borderRadius: 14, padding: "0.6rem", boxSizing: "border-box", minWidth: 0, ...stack("0.5rem"), ...(hot ? { boxShadow: "0 0 0 2px rgba(198,75,0,0.25)" } : {}) }}>
      <div style={{ display: "flex", gap: "0.6rem", alignItems: "center" }}>
        {!free && (
          <span style={{ width: 48, height: 48, flex: "0 0 auto", borderRadius: 10, overflow: "hidden", background: "#fff", display: "block" }}>
            <ProductImage pictureLink={product?.picture_link} name={name} width={480} rotation={product?.rotation_override}
              imgStyle={{ width: "100%", height: "100%", objectFit: "contain" }} placeholderStyle={{ width: "100%", height: "100%", fontSize: "0.6rem" }} />
          </span>
        )}
        <span style={{ flex: 1, minWidth: 0, display: "grid", gap: "0.1rem" }}>
          <span style={{ fontFamily: tokens.assistant, fontWeight: 700, color: tokens.text, overflowWrap: "anywhere", whiteSpace: free ? "pre-wrap" : undefined, lineHeight: 1.3, textDecoration: l ? undefined : "line-through" }}>{name}</span>
          {!free && <span style={{ ...muted, fontSize: "0.84rem" }}>{base ? `שורה ${base.line} · ` : ""}<bdi dir="ltr">{code || "ללא קוד"}</bdi></span>}
          {!free && <span style={{ ...muted, fontSize: "0.84rem" }}>{price === null ? "אין מחיר" : `${ils(price)} ליח׳`}{l && price !== null ? ` · סה״כ ${ils(lineTotal(l.quantity, price))}` : ""}{l && base && toCents(price) !== toCents(base.price_nis) ? ` · היה ${ils(base.price_nis)}` : ""}</span>}
          {!base && product && !product.is_active && <span><Pill tone="warn">לא מוצג באתר</Pill></span>}
        </span>
      </div>
      {!l ? (
        <div style={{ ...row, justifyContent: "space-between" }}>
          <strong style={{ color: TONE.bad.fg, fontFamily: tokens.assistant }}>הוסר מההצעה</strong>
          <button type="button" onClick={() => actions.restore(base!.line)} aria-label={`להחזיר את השורה: ${name}`} style={smallBtn}>להחזיר את השורה</button>
        </div>
      ) : (
        <div style={{ ...row, justifyContent: "space-between" }}>
          {free ? <span style={muted}>שורת טקסט</span>
            // A return line, or one of 0, came like this from Rivhit. It stays as it is or goes; it has no other legal quantity here.
            : l.quantity <= 0 ? <span style={{ ...muted, color: tokens.text, fontWeight: 700 }}>כמות <bdi dir="ltr">{formatQty(l.quantity)}</bdi></span>
            : <Qty k={k} value={l.quantity} label={name} actions={actions} />}
          <button type="button" onClick={() => actions.remove(k)} aria-label={`הסרת ${name}`} style={{ ...smallBtn, color: TONE.bad.fg }}>הסרה</button>
        </div>
      )}
      {qtyChanged && <span style={{ ...muted, fontWeight: 700, color: TONE.warn.fg }}>הכמות הייתה {formatQty(base!.quantity)}</span>}
      {l && !free && canPrice && (showPrice || unpriced
        ? <Price k={k} value={price} own={l.price_nis} added={!base} label={name} actions={actions} onClose={unpriced ? null : () => setShowPrice(false)} />
        : <button type="button" onClick={() => setShowPrice(true)} style={{ ...smallBtn, justifySelf: "start" }}>שינוי מחיר</button>)}
    </li>
  );
});

/** Nobody goes from the keys to a scanner faster than that, unless he has it in his other hand. */
const HAND_MS = 400;
const stepBtn = { ...choiceBtn(false), width: 48, minHeight: 48, fontSize: "1.3rem", flex: "0 0 auto", padding: 0 } as const;

/** A field at one moment: what was typed in it (null = nothing), and what its line had. */
type Before<T> = { text: string | null; kept: T };

/**
 * A number of one line, typed. A legal text goes into the line at once. While it is not legal the line keeps what it had
 * when typing began, the field is red, and nothing can be sent.
 *
 * `shown` = the number the line has now. When it is not the one this text put there, a button or a scan has changed it
 * since, and the field shows the line: what is on the screen is what will be sent.
 * `kept` = the same as the line stores it (of a price: null = the server's own).
 */
function useNumberField<T>({ id, shown, kept, parse, set, actions: { bad, scan, missed } }: {
  id: string; shown: number | null; kept: T; parse: (raw: string) => ParsedNumber; set: (v: number | T) => void; actions: RowActions;
}) {
  const [typed, setTyped] = useState<{ text: string; shown: number | null; err: string } | null>(null);
  const live = typed?.shown === shown ? typed : null;
  if (typed && !live) setTyped(null); // over, also when the line gets the same number again ("ביטול")
  const inField = live?.text ?? String(shown ?? "");
  const err = live?.err ?? "", red = !!err;
  // Counted from here and not by the buttons: whatever takes the text away (a scan, "ביטול", the end of the line) takes it off the count, and nothing else does.
  useEffect(() => { if (!red) return; bad(id, true); return () => bad(id, false); }, [red, id, bad]);
  const start = useRef({ shown, kept });
  /** The last keys, and the field before them: a barcode that was scanned into the field leaves no trace. A pause cuts them into pieces.
   *  `first` = before the first piece, `last` = before this one, `all` = the keys of all of them. `torn` = there is a piece before this one.
   *  `quick` = and it came as only a scanner types. `even` = no pause in this one, however small. */
  const run = useRef<{ first: Before<T>; last: Before<T>; all: string; torn: boolean; quick: boolean; even: boolean; named: boolean; from: number; to: number; keys: number }>(
    { first: { text: null, kept }, last: { text: null, kept }, all: "", torn: false, quick: false, even: true, named: true, from: 0, to: -Infinity, keys: 0 });
  /** True = a legal text. */
  const type = (text: string): boolean => {
    if (!live) start.current = { shown, kept };
    const p = parse(text);
    setTyped({ text, shown: p.ok ? p.value : start.current.shown, err: p.ok ? "" : p.error });
    set(p.ok ? p.value : start.current.kept);
    return p.ok;
  };
  const put = (v: number | T) => { setTyped(null); set(v); };
  const settle = () => { if (!err) setTyped(null); };
  const guard = useQtyBurstGuard({
    getValue: () => inField,
    setValue: () => undefined, // below, once it is known what came
    onBurst: (code) => {
      const r = run.current;
      // A whole code right behind a number that he typed: he pulled the trigger with his other hand, and the number is his.
      // Otherwise it is only the rest of a code with a hole in it, and the "number" was its beginning.
      const broken = r.torn && (r.quick || !r.even || !isWholeBarcode(code) || isWholeBarcode(r.all));
      const { text, kept: was } = broken ? r.first : r.last;
      // What was typed before the scan is complete: whatever is typed after it begins there.
      if (text === null) put(was); else if (type(text)) setTyped(null);
      if (broken) missed(); else scan(code);
    },
    onEnter: () => {
      const t = (live?.text ?? "").trim();
      // From a scanner too slow for the burst to be recognised. No quantity and no price is that long.
      if (/^\d{8,}$/.test(t)) { put(start.current.kept); scan(t); } else settle();
    },
  });
  return {
    err, put,
    input: {
      value: inField, "aria-invalid": !!err, inputMode: "decimal", dir: "ltr", autoComplete: "off",
      onFocus: (e: FocusEvent<HTMLInputElement>) => e.currentTarget.select(),
      onChange: (e: ChangeEvent<HTMLInputElement>) => type(e.target.value),
      onBlur: settle,
      onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => {
        // A key without a name: the phone's own keyboard, or a terminal that puts the code into the field as a text.
        const r = run.current, at = e.timeStamp, gap = at - r.to, named = e.key.length === 1, isChar = named || e.key === "Unidentified";
        const other = named !== r.named; // typed on the glass, and then the scanner: no part of one code
        if (isChar && (other || gap > WEDGE_MAX_GAP_MS)) {
          // After a pause. What came as quick as a scanner before it, or only a moment ago, may be the beginning of the same code.
          const quick = r.quick || (r.keys > 2 && (r.to - r.from) / (r.keys - 1) <= WEDGE_MAX_AVG_MS);
          const torn = !other && gap < (quick ? WEDGE_IDLE_MS : HAND_MS);
          const last = { text: live?.text ?? null, kept };
          run.current = { first: torn ? r.first : last, last, all: torn ? r.all : "", torn, quick: torn && quick, even: true, named, from: at, to: at, keys: 0 };
        } else if (isChar && gap > WEDGE_MAX_AVG_MS) r.even = false;
        if (isChar) { const n = run.current; n.to = at; n.keys++; n.all += e.key; }
        guard(e);
        // Enter: what comes next is another code. Shift is a part of it: a capital letter.
        if (!isChar && e.key !== "Shift") run.current = { ...run.current, to: -Infinity, keys: 0, torn: false, quick: false };
      },
    } as const,
  };
}
const redFrame = { border: `2px solid ${TONE.bad.fg}` } as const;

function Qty({ k, value, label, actions }: { k: string; value: number; label: string; actions: RowActions }) {
  const f = useNumberField({ id: `${k}:q`, shown: value, kept: value, parse: parseQuantity, set: (v) => actions.qty(k, v), actions });
  const bump = (by: number) => { const v = round2(value + by); if (v > 0 && v <= 1_000_000) f.put(v); };
  return (
    <span style={{ display: "grid", gap: "0.25rem", minWidth: 0 }} data-bad={f.err ? "" : undefined}>
      <span style={{ display: "flex", gap: "0.35rem", alignItems: "center" }}>
        <button type="button" aria-label={`פחות: ${label}`} disabled={value <= 1} onClick={() => bump(-1)} style={{ ...stepBtn, opacity: value <= 1 ? 0.4 : 1 }}>−</button>
        <input data-testid="q-e-qty" aria-label={`כמות: ${label}`} {...f.input} style={{ ...field, width: 84, textAlign: "center", fontWeight: 700, ...(f.err ? redFrame : {}) }} />
        <button type="button" aria-label={`עוד: ${label}`} onClick={() => bump(1)} style={stepBtn}>+</button>
      </span>
      {f.err && <span role="alert" style={{ ...muted, color: TONE.bad.fg }}>{f.err}</span>}
    </span>
  );
}

/** `own` = the price a person set, null = the server's price. `onClose` null = there is no other price to go back to. */
function Price({ k, value, own, added, label, actions, onClose }: { k: string; value: number | null; own: number | null; added: boolean; label: string; actions: RowActions; onClose: (() => void) | null }) {
  const f = useNumberField({ id: `${k}:p`, shown: value, kept: own, parse: (raw) => parseQuotePrice(raw, added), set: (v) => actions.price(k, v), actions });
  return (
    <div style={{ ...stack("0.3rem") }} data-bad={f.err ? "" : undefined}>
      <div style={row}>
        <label style={{ ...labelStyle, flex: "0 1 130px" }}>מחיר ליחידה
          <input data-testid="q-e-price" aria-label={`מחיר: ${label}`} {...f.input} style={{ ...field, textAlign: "center", ...(f.err ? redFrame : {}) }} />
        </label>
        {onClose && <button type="button" onClick={() => { f.put(null); onClose(); }} style={{ ...smallBtn, alignSelf: "end", minHeight: 48 }}>{added ? "מחיר המחירון" : "המחיר המקורי"}</button>}
      </div>
      {f.err && <span role="alert" style={{ ...muted, color: TONE.bad.fg }}>{f.err}</span>}
    </div>
  );
}
