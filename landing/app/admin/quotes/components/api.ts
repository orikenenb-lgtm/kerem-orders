// Every network call of the quotes screens, in one place, plus the types the
// views share. Names and shapes: docs/quotes/CONTRACT.md. The browser has no
// access to the tables: reads and writes go only through the RPCs and the
// `quotes` edge function.

import type { Dispatch, SetStateAction } from "react";
import { supabase } from "../../../../lib/supabaseClient";
import { SUPABASE_REGION } from "../../../../lib/supabaseUrl";
import {
  networkError, parseQuoteAccess, parseQuoteError, PickStore, queueKey,
  type ClientLine, type Correction, type CorrectionAck, type CorrectionGet, type LiveQuote, type MarkAck, type MarkState, type PickStatus,
  type ProductInfo, type QuoteAccess, type QuoteAlert, type QuoteCustomer, type QuoteError, type QuoteFilter, type QuoteGet, type QuoteResult,
  type QuoteRow, type QuoteSettings,
} from "../../../../lib/quotes";

// ------------------------------------------------ props shared by the views --

export type QuotesView = "quote" | "edit" | "new" | "mine" | "approvals" | "settings";
export type NavTarget = {
  q?: number | null;
  view?: QuotesView | null;
  /** A correction id: the draft to open (edit / new) or the item to open (approvals). */
  c?: string | null;
  /** The replaced quote the user was moved from. */
  from?: number | null;
  /** Open a replaced quote as it is, to look at it, instead of moving to the new one. */
  old?: boolean;
};
export type Navigate = (to: NavTarget) => void;

/** Edge `status`. */
export type SendingStatus = { writes_enabled: boolean; approval_required: boolean; allowed: "all" | "list"; env_off: boolean };

/** Every view gets these. */
export type ViewProps = {
  access: QuoteAccess;
  user: { id: string; name: string };
  navigate: Navigate;
  /** null = not known: no answer yet, or the last one is too old to rely on. The page itself shows the "sending is off" notice. */
  sending: SendingStatus | null;
  /** Ask now: after changing a setting or stopping the sending, and before a decision that depends on it. */
  refreshSending: () => Promise<SendingStatus | null>;
};
export type PendingList = { corrections: Correction[]; alerts: QuoteAlert[] };
/** `?q=<number>&view=edit` and optionally `&c=<correction id>`. */
export type EditViewProps = ViewProps & { number: number; correctionId: string | null };
/** `?view=new` and optionally `&c=<correction id>`. */
export type NewViewProps = ViewProps & { correctionId: string | null };
/** `?view=approvals` and optionally `&c=<correction id>`. */
export type ApprovalsViewProps = ViewProps & { correctionId: string | null; /** What waits, for the number on the tab. */ onPending: Dispatch<SetStateAction<PendingList | null>> };
export type SettingsViewProps = ViewProps;
export type QuoteViewProps = ViewProps & { number: number; from: number | null; old: boolean };

// ------------------------------------------------------------- plumbing ----

/** A request without an answer must end, or the queue of marks waits forever. */
const RPC_TIMEOUT_MS = 20_000;
const EDGE_TIMEOUT_MS = 45_000;
/** send and resolve talk to Rivhit several times in one run. */
const SEND_TIMEOUT_MS = 150_000;
const bad = (err: QuoteError): { ok: false; err: QuoteError } => ({ ok: false, err });
const unexpected = () => bad({ code: "SERVER", value: null, message: "", retryable: true });

async function rpc<T>(name: string, args: Record<string, unknown>, isValid: (d: unknown) => boolean = (d) => d !== null && d !== undefined): Promise<QuoteResult<T>> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), RPC_TIMEOUT_MS);
  try {
    const { data, error, status } = await supabase.rpc(name, args).abortSignal(ctl.signal);
    if (ctl.signal.aborted) return bad(networkError());
    if (error) return bad(parseQuoteError({ message: error.message, code: error.code, status }));
    // Never report a save the server did not confirm.
    return isValid(data) ? { ok: true, data: data as T } : unexpected();
  } catch {
    return bad(networkError());
  } finally {
    clearTimeout(t);
  }
}
const isList = Array.isArray;
const hasVersion = (d: unknown) => typeof (d as { version?: unknown } | null)?.version === "number";

async function edge<T>(body: Record<string, unknown>, timeout = EDGE_TIMEOUT_MS): Promise<QuoteResult<T>> {
  try {
    // Left alone, the function starts near the phone and goes to the database and back for every single query:
    // 3 to 7 seconds to open a quote. Next to the database only the phone's own request makes that trip.
    const { data, error } = await supabase.functions.invoke("quotes", { body, timeout, region: SUPABASE_REGION });
    if (error) {
      const name = (error as { name?: string }).name ?? "";
      if (name === "FunctionsFetchError" || name === "FunctionsRelayError") return bad(networkError());
      const res = (error as { context?: Response }).context;
      let b: Record<string, unknown> | null = null;
      try { b = (await res?.json()) as Record<string, unknown>; } catch { /* not JSON */ }
      return bad(edgeError(b, res?.status));
    }
    const d = data as Record<string, unknown> | null;
    if (!d || typeof d !== "object") return unexpected();
    if (typeof d.error === "string") return bad(edgeError(d, 200));
    return { ok: true, data: d as T };
  } catch {
    return bad(networkError());
  }
}
function edgeError(b: Record<string, unknown> | null, status?: number): QuoteError {
  const code = typeof b?.error === "string" ? b.error : "";
  const he = typeof b?.message === "string" ? b.message : "";
  const e = parseQuoteError({ message: code, status });
  return { ...e, message: he || code, ...(b ? { detail: b } : {}) };
}

// ----------------------------------------------------------------- reads ---

export async function fetchAccess(): Promise<QuoteResult<QuoteAccess>> {
  const r = await rpc<unknown>("my_quote_access", {});
  return r.ok ? { ok: true, data: parseQuoteAccess(r.data) } : r;
}
/** `limit`: more than one page in one answer; the server gives 100 at most. */
export type SearchParams = { q: string; from: string | null; to: string | null; filter: QuoteFilter; offset: number; limit?: number };
export const PAGE_SIZE = 50;
export const MAX_ROWS = 100;
export const searchQuotes = (p: SearchParams) => rpc<QuoteRow[]>("quotes_search", {
  p_q: p.q.trim() || null, p_from: p.from || null, p_to: p.to || null, p_filter: p.filter, p_limit: p.limit ?? PAGE_SIZE, p_offset: p.offset,
}, isList);
export const fetchQuote = (number: number) => rpc<QuoteGet>("quote_get", { p_number: number }, (d) => !!(d as QuoteGet | null)?.quote);
export const fetchCorrection = (id: string) => rpc<CorrectionGet>("quote_correction_get", { p_id: id }, (d) => !!(d as CorrectionGet | null)?.correction);
export const fetchMine = (limit = 50) => rpc<Correction[]>("quotes_mine", { p_limit: limit }, isList);
let mineAsked: ReturnType<typeof fetchMine> | null = null;
/** For the badge and the list when "התיקונים שלי" opens: both need the same answer at the same moment. */
export const openMine = () => (mineAsked ??= fetchMine().finally(() => { mineAsked = null; }));
export const fetchPending = () => rpc<PendingList>("quotes_pending", {}, (d) => isList((d as { corrections?: unknown } | null)?.corrections));
export const searchCustomers = (q: string) => rpc<QuoteCustomer[]>("quotes_customers", { p_q: q.trim().slice(0, 64) }, isList);
export const searchProducts = (q: string) => rpc<ProductInfo[]>("quotes_products", { p_q: q.trim().slice(0, 64) }, isList);

// --------------------------------------------------------------- picking ---

export const markLine = (p: {
  number: number; line: number; item_id: number; line_quantity: number; state: MarkState | null; picked_qty: number; note: string; expected_version: number;
}) => rpc<MarkAck>("quote_mark_line", {
  p_number: p.number, p_line: p.line, p_item_id: p.item_id, p_line_quantity: p.line_quantity, p_state: p.state,
  p_picked_qty: p.state === null ? null : p.picked_qty, p_note: p.note || null, p_expected_version: p.expected_version,
}, hasVersion);
export const setPickStatus = (number: number, status: PickStatus, expectedVersion: number) =>
  rpc<{ version: number }>("quote_set_pick_status", { p_number: number, p_status: status, p_expected_version: expectedVersion }, hasVersion);
export const setNote = (number: number, note: string, expectedVersion: number) =>
  rpc<{ version: number }>("quote_set_note", { p_number: number, p_note: note, p_expected_version: expectedVersion }, hasVersion);

// ----------------------------------------------------------- corrections ---

export type LockResult = { ok: boolean; lock_name: string | null; lock_until: string | null };
export const lockQuote = (number: number) => rpc<LockResult>("quote_lock", { p_number: number });
export const unlockQuote = (number: number) => rpc<unknown>("quote_unlock", { p_number: number }, () => true);

export type SaveParams = {
  /** Made with newUuid() BEFORE the first save, so a repeated save is the same save. */
  id: string;
  kind: "correction" | "new";
  source_number: number | null;
  customer_id: number | null;
  /** From toClientLines(). */
  lines: ClientLine[];
  /** null = keep the source's comments. */
  comments: string | null;
  reason: string | null;
  base_hash: string | null;
  /** 0 = create. */
  expected_version: number;
};
/** What was just sent or cancelled here, and the version it had. Rows that were read before still call it a draft, and the
 *  next screen would say "you have not sent it yet" until the server answers. One that is opened again has a later version. */
export const overHere = new Map<string, number>();
const thenOver = async (id: string, v: number, call: Promise<QuoteResult<CorrectionAck>>) => { const r = await call; if (r.ok) overHere.set(id, v); return r; };
export const saveCorrection = (p: SaveParams) => rpc<CorrectionAck>("quote_save_correction", {
  p_id: p.id, p_kind: p.kind, p_source_number: p.source_number, p_customer_id: p.customer_id, p_lines: p.lines,
  p_comments: p.comments, p_reason: p.reason, p_base_hash: p.base_hash, p_expected_version: p.expected_version,
}, hasVersion);
export const submitCorrection = (id: string, v: number) => thenOver(id, v, rpc("quote_submit", { p_id: id, p_expected_version: v }, hasVersion));
export const approveCorrection = (id: string, v: number) => rpc<CorrectionAck>("quote_approve", { p_id: id, p_expected_version: v }, hasVersion);
export const rejectCorrection = (id: string, reason: string, v: number) => rpc<CorrectionAck>("quote_reject", { p_id: id, p_reason: reason, p_expected_version: v }, hasVersion);
export const reopenCorrection = (id: string, v: number) => rpc<CorrectionAck>("quote_reopen", { p_id: id, p_expected_version: v }, hasVersion);
/** comments null = the server keeps what it has; the save that follows sets them. */
export const rebaseCorrection = (id: string, lines: ClientLine[], baseHash: string, v: number, comments: string | null) =>
  rpc<CorrectionAck>("quote_rebase", { p_id: id, p_lines: lines, p_base_hash: baseHash, p_expected_version: v, p_comments: comments }, hasVersion);
export const cancelCorrection = (id: string, v: number) => thenOver(id, v, rpc("quote_cancel_correction", { p_id: id, p_expected_version: v }, hasVersion));
export const retryCorrection = (id: string, v: number) => rpc<CorrectionAck>("quote_retry", { p_id: id, p_expected_version: v }, hasVersion);
export const resolveAlert = (id: number, note: string) => rpc<unknown>("quote_resolve_alert", { p_id: id, p_note: note }, () => true);

// -------------------------------------------------------------- settings ---

export const stopSending = (reason: string) => rpc<unknown>("quotes_stop", { p_reason: reason }, () => true);
/** null in the first three = leave as it is. Everyone only by allow_all. */
export const saveSettings = (p: { writes_enabled?: boolean | null; approval_required?: boolean | null; allowed_customer_ids?: number[] | null; allow_all?: boolean }) =>
  rpc<QuoteSettings>("quotes_set_settings", {
    p_writes_enabled: p.writes_enabled ?? null, p_approval_required: p.approval_required ?? null,
    p_allowed_customer_ids: p.allowed_customer_ids ?? null, p_allow_all: p.allow_all === true,
  });
export type AccessRow = { user_id: string; level: "worker" | "approver"; name: string | null };
export const fetchAccessList = () => rpc<AccessRow[]>("quotes_access_list", {}, isList);
export const setAccess = (userId: string, level: "worker" | "approver" | "none") => rpc<unknown>("quotes_set_access", { p_user_id: userId, p_level: level }, () => true);
export type TeamRow = { user_id: string; full_name: string | null; business_name: string | null; email: string | null; role: string | null; level: string | null };
/** The existing owner-only staff list (supabase/2026-11-staff-access.sql). */
export const fetchTeam = () => rpc<TeamRow[]>("team_list", {}, isList);

// --------------------------------------------------------- edge function ---

export type DetailsAnswer = LiveQuote;
export const fetchSending = () => edge<SendingStatus>({ action: "status" });
/** The live quote from Rivhit (or a copy under 15 seconds old). */
export async function fetchDetails(number: number): Promise<QuoteResult<DetailsAnswer>> {
  const r = await edge<DetailsAnswer>({ action: "details", number });
  return !r.ok || r.data.quote?.quote ? r : unexpected();
}
export const refreshList = () => edge<Record<string, unknown>>({ action: "refresh_list" });
/** `last_error` = the engine's code (SENDING_OFF, SOURCE_CHANGED…), also in a 200 answer; resolve
 *  does not return it. `stopped` = another run has it. */
export type SendAnswer = { id: string; status: Correction["status"] | null; last_error?: string | null; new_number: number | null; stopped?: string };
/** After an approval. A lost answer is fine: the server goes on by itself. */
export const sendCorrection = (id: string) => edge<SendAnswer>({ action: "send", correction_id: id }, SEND_TIMEOUT_MS);
export type ResolveOutcome = "keep_new" | "keep_old" | "none";
/** `searched` = the person looked for the missing quote in Rivhit himself (asked for with `confirm: "searched"`). */
export const resolveCorrection = (id: string, outcome: ResolveOutcome, note: string, expectedVersion: number, searched = false) =>
  edge<SendAnswer>({ action: "resolve", correction_id: id, outcome, note, expected_version: expectedVersion, ...(searched ? { searched: true } : {}) }, SEND_TIMEOUT_MS);

// ------------------------------------------------------- the pick stores ---

export const browserStorage = (): Storage | null => {
  try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; }
};

/** What one scan marks while picking. All of the line: he takes a product once, and the lines are of 12 and 24. Whoever
 *  scans piece by piece turns that on, and this device remembers it. */
const ONE_BY_ONE = "kt-pick-one-by-one";
export const scansWhole = (): boolean => { try { return browserStorage()?.getItem(ONE_BY_ONE) !== "1"; } catch { return true; } };
export const keepScanWhole = (whole: boolean): void => {
  try { if (whole) browserStorage()?.removeItem(ONE_BY_ONE); else browserStorage()?.setItem(ONE_BY_ONE, "1"); } catch { /* it holds for this visit */ }
};

const stores = new Map<string, PickStore>();

/** One store per user and quote. It lives as long as the page, so marks keep
 *  going out after the worker moved on to another quote. */
export function getPickStore(user: { id: string; name: string }, number: number): PickStore {
  const key = queueKey(user.id, number);
  let s = stores.get(key);
  if (!s) {
    // Marks belong to the person who made them, never to whoever is signed in now.
    const mine = async () => (await supabase.auth.getSession()).data.session?.user.id === user.id;
    s = new PickStore({
      key, userName: user.name || null, storage: browserStorage(),
      sendMark: async (e) => (await mine())
        ? markLine({ number, line: e.line, item_id: e.item_id, line_quantity: e.line_quantity, ...e.want, expected_version: e.expected_version }) : unexpected(),
      sendNote: async (note, v) => (await mine()) ? setNote(number, note, v) : unexpected(),
      fetchQuote: () => fetchQuote(number),
      fetchLive: () => fetchDetails(number),
    });
    s.setWhole(scansWhole());
    stores.set(key, s);
  }
  return s;
}
export function kickAllStores(): void { for (const s of stores.values()) s.kick(); }
export function syncStoreFromStorage(key: string | null): void { if (key) stores.get(key)?.syncFromStorage(); }
/** Another user signed in, or signed out: stop sending the previous user's marks. */
export function dropOtherStores(userId: string): void {
  for (const [k, s] of stores) if (!k.includes(`:${userId}:`)) { s.stop(); stores.delete(k); }
}
