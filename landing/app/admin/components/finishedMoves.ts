// The moves to "ניגמרים" and back that this page has on its way. One state for one product: every button of that product
// says the same, and a button that is drawn anew goes on where it was. The words are in lib/finished.ts.
//
// The request is written down on the server the moment he says yes. Whatever happens to this page after that, it is there,
// and finished_products() brings it back. To Rivhit they go one after the other; the next press does not wait for that.

import { refreshCatalog } from "../../../lib/catalogStore";
import {
  alreadySay, doneBut, doneSay, isThere, lostSay, otherSay, refusedSay, SIMULATED, statusSay, toRequest, wayOf,
  type OpenItem, type RequestRow, type RequestStatus, type Say,
} from "../../../lib/finished";
import { whenWiped } from "../../../lib/identity";
import { parseRpcError } from "../../../lib/inventory";
import { supabase } from "../../../lib/supabaseClient";
import { closeItemEdit, invokeSync, type Result } from "../inventory/components/api";

export type Product = { id: string; name: string };
export type Step = {
  back: boolean;
  /** busy = nothing to press. done = it is where he wants it. stop = it is not, and `say` tells why. */
  at: "busy" | "done" | "stop";
  say: Say;
  /** Its request on the server, for as long as that can be continued or closed. */
  request?: { id: string; status: RequestStatus };
  /** Where it came from (done), or where it is again (done, back). */
  category?: string | null;
  /** done: it was moved just now, and in earnest. */
  moved?: boolean;
  since: number;
};

const steps = new Map<string, Step>();
const listeners = new Set<() => void>();
let no = 0;
const ring = () => { no++; for (const f of [...listeners]) f(); };
export const subscribe = (f: () => void): (() => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
export const stepOf = (id: string): Step | undefined => steps.get(id);
/** Another number after every change. */
export const stepsNo = (): number => no;
export const onTheWay = (): boolean => [...steps.values()].some((s) => s.at === "busy");
/** How many were really moved since this page was loaded. */
export const movedNo = (): number => moved;
let moved = 0;
/** Those that stopped, and whose request is still there to be continued. */
export const stopped = (): string[] => [...steps].flatMap(([id, s]) => (s.at === "stop" && s.request ? [id] : []));

/** Whoever signs in after him on the same phone sees nothing of this, and an answer that is still on its way finds nobody. */
let era = 0;
type Job = Product & { back: boolean; era: number };
const job = (p: Product, back: boolean): Job => ({ id: p.id, name: p.name, back, era });

function put(j: Job, s: Omit<Step, "back" | "since">): void {
  if (j.era !== era) return;
  steps.set(j.id, { ...s, back: j.back, since: performance.now() });
  ring();
}
const busy = (j: Job, text: string, request?: Step["request"]) => put(j, { at: "busy", say: { tone: "ok", text }, request });
const going = (j: Job, request?: Step["request"]) => busy(j, j.back ? "מחזיר…" : "מעביר…", request);

// ------------------------------------------------------- who is looking ---

/** Buttons on the screen, by product. */
const held = new Map<string, number>();
const letGo = (id: string) => { const s = steps.get(id); if (s && !held.get(id) && s.at !== "busy" && (s.at === "done" || !s.request)) { steps.delete(id); ring(); } };
/** A button of this product is on the screen. What it said is not said again to whoever comes much later. */
export function hold(id: string): () => void {
  held.set(id, (held.get(id) ?? 0) + 1);
  return () => {
    held.set(id, (held.get(id) ?? 1) - 1);
    setTimeout(letGo, 10_000, id);
  };
}
/** He went on before it was over, and no button is there to say what came of it. Never silently: FinishedButton.tsx says it over whatever he is looking at. */
let tell: (name: string, say: Say | null) => void = () => {};
export const whenUnseen = (f: typeof tell): void => { tell = f; };

whenWiped(() => { era++; steps.clear(); tell("", null); ring(); });

/** What is not at Rivhit yet goes there only from this page. Whoever closes it now is asked by the browser. */
let asks = false;
const stay = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
subscribe(() => {
  const waits = [...steps.values()].some((s) => s.at === "busy" && s.request?.status !== "in_progress");
  if (waits === asks) return;
  asks = waits;
  if (asks) window.addEventListener("beforeunload", stay); else window.removeEventListener("beforeunload", stay);
});

/** The product list on this very phone still has it, or does not have it yet. Once for several in a row. */
let stale = false;
function over(j: Job, s: Omit<Step, "back" | "since">): void {
  put(j, s);
  if (j.era !== era) return;
  if (s.moved) { moved++; stale = true; ring(); }
  if (stale && !onTheWay()) { stale = false; void refreshCatalog("member", true); }
  if (!held.get(j.id)) { tell(j.name, s.say); letGo(j.id); }
}

// ----------------------------------------------------------- the server ---

const wait = (ms: number) => new Promise<void>((ok) => { setTimeout(ok, ms); });
/** On a dead line a question has no answer, not even "no". */
export const within = <T, O = T>(ms: number, answer: PromiseLike<T>, otherwise: O): Promise<T | O> => Promise.race([answer, wait(ms).then(() => otherwise)]);
const NO_LINE = { ok: false, err: { kind: "network" } } as const;

function ask(j: Job): Promise<Result<string>> {
  const q = supabase.rpc("finished_request", { p_product_id: j.id, p_back: j.back }).then(({ data, error, status }): Result<string> => (
    error ? { ok: false, err: parseRpcError({ message: error.message, code: error.code, status }) }
      : typeof data === "string" && data ? { ok: true, data } : { ok: false, err: { kind: "other", message: "" } }));
  return within<Result<string>>(20_000, q, NO_LINE);
}
/** null = it could not be read. */
function read(id: string): Promise<RequestRow | null> {
  const q = supabase.from("product_edit_requests").select("id,status,last_error,retry_at,old_group_id,new_group_id,old_category,new_category").eq("id", id).maybeSingle();
  return within(15_000, q.then(({ data }) => toRequest(data), () => null), null);
}
/** What the site itself has now. null = it could not be read. */
function onSite(id: string): Promise<{ group_id?: number; is_active?: boolean } | null> {
  const q = supabase.from("products").select("group_id,is_active").eq("id", id).maybeSingle();
  return within(10_000, q.then(({ data }) => data, () => null), null);
}

/** Longer than the server needs for its three questions to Rivhit, even when each of them hangs. */
const APPLY_MS = 75_000;
const POLL_MS = 2_500, POLLS = 16;

let line: Promise<unknown> = Promise.resolve();
/** Into the line. `tried` = not for the first time: what came of the last try is looked up before anything is sent. */
function send(j: Job, id: string, tried: boolean): void {
  const request = { id, status: "pending" } as const;
  if (sending) busy(j, "ממתין לתורו…", request); else going(j, request);
  sending++;
  line = line.then(async () => { if (j.era === era) await go(j, id, tried); }).catch(() => lost(j, id)).then(() => { sending--; });
}
let sending = 0;
const lost = (j: Job, id: string) => over(j, { at: "stop", say: lostSay(j.back), request: { id, status: "unknown" } });

async function go(j: Job, id: string, tried: boolean): Promise<void> {
  going(j, { id, status: "in_progress" });
  let row = tried ? await read(id) : null;
  if (tried && !row) return lost(j, id);
  let simulated: boolean | undefined; // its answer says which. Not known: that got lost
  // Also when somebody seems to be at it: the server knows whether that one is still alive, and refuses if he is.
  if (!row || !["done", "failed", "cancelled"].includes(row.status)) {
    const r = await within<Result<{ status?: string; message?: string; mode?: string } | null>>(APPLY_MS, invokeSync({ action: "apply_item_edit", request_id: id }), NO_LINE);
    simulated = r.ok && r.data?.mode ? r.data.mode === "simulation" : undefined;
    // The request itself knows best, also when the answer was lost on its way here.
    row = (await read(id)) ?? (r.ok ? toRequest({ id, status: r.data?.status, last_error: r.data?.message }) : null);
  }
  void settle(j, id, row, simulated); // the next one in the line does not wait for that
}

async function settle(j: Job, id: string, first: RequestRow | null, simulated?: boolean): Promise<void> {
  let row = first;
  // The line was cut and the server went on alone, or another tab or another manager is at it.
  for (let i = 0; row?.status === "in_progress" && i < POLLS; i++) {
    await wait(POLL_MS);
    if (j.era !== era) return;
    row = (await read(id)) ?? row;
  }
  if (!row) return lost(j, id);
  if (row.status !== "done") return over(j, { at: "stop", say: statusSay(row.status, row.last_error, j.back, false, row.waits), request: row.status === "cancelled" ? undefined : { id, status: row.status }, moved: row.waits });
  const category = j.back ? row.new_category : row.old_category;
  const site = simulated || row.last_error ? null : await onSite(j.id);
  // In a simulation the request is done as well, and nothing was moved. When the answer that says so got lost, the site shows it.
  if (simulated ?? (site && site.group_id !== row.new_group_id)) return over(j, { at: "stop", say: SIMULATED });
  const hidden = j.back && site?.is_active === false; // by hand: the product, or its whole category
  over(j, { at: "done", say: doneSay(j.back, category, { ...doneBut(row.last_error), hidden }), category, moved: true });
}

// ------------------------------------------------------- what he can do ---

const isBusy = (id: string) => steps.get(id)?.at === "busy";

/** He said yes. A second tap while it is on its way does nothing. */
export async function move(p: Product, back: boolean): Promise<void> {
  if (isBusy(p.id)) return;
  const j = job(p, back);
  if (sending) busy(j, "ממתין לתורו…"); else going(j);
  const r = await ask(j);
  if (j.era !== era) return;
  if (r.ok) return send(j, r.data, false);
  if (r.err.kind !== "edit_pending") {
    if (isThere(r.err)) return over(j, { at: "done", say: alreadySay(back) });
    return over(j, { at: "stop", say: refusedSay(r.err, back) });
  }
  // The product has a request that is not over: this very one (its answer was lost), the other way, or a new name.
  const id = r.err.requestId;
  const row = await read(id);
  if (!row) return over(j, { at: "stop", say: refusedSay({ kind: "network" }, back) });
  const way = wayOf(row);
  if (way === (back ? "back" : "move")) return send(j, id, true);
  over({ ...j, back: way ? way === "back" : back }, { at: "stop", say: otherSay(way), request: way ? { id, status: row.status } : undefined });
}

/** The same request goes on. Nothing is written twice: the server reads Rivhit before it writes. */
export function goOn(p: Product): void {
  const s = steps.get(p.id);
  if (s?.request && s.at === "stop") send(job(p, s.back), s.request.id, true);
}

/** Closes a request that is not over, on the server: or its product could never be changed again. true = it is closed. */
async function close(j: Job, s: Step & { request: NonNullable<Step["request"]> }): Promise<boolean> {
  const { request } = s;
  const r = await within<Result<null>>(20_000, closeItemEdit(request.id, "נסגר במסך ״מוצרים שנגמרו״"), NO_LINE);
  if (j.era !== era) return false;
  if (r.ok || request.status === "failed") return true;
  if (r.err.kind === "network") { over(j, { at: "stop", say: { ...s.say, tone: "bad", text: "אין חיבור, והבקשה לא נסגרה." }, request }); return false; }
  // It went on meanwhile, somewhere else.
  const row = await read(request.id);
  if (row?.status === "in_progress") over(j, { at: "stop", say: statusSay("in_progress", null, j.back), request: { id: row.id, status: row.status } });
  else void settle(j, request.id, row);
  return false;
}
/** Puts away what stands there. */
export async function drop(p: Product): Promise<void> {
  const s = steps.get(p.id);
  if (!s || s.at === "busy") return;
  if (s.request) {
    const j = job(p, s.back);
    busy(j, "סוגר…", s.request);
    if (!(await close(j, { ...s, request: s.request }))) return;
  }
  steps.delete(p.id);
  ring();
}
/** This request can never be finished. A new one can. */
export async function anew(p: Product): Promise<void> {
  const s = steps.get(p.id);
  if (!s?.request || s.at === "busy") return;
  const j = job(p, s.back);
  going(j, s.request);
  if (!(await close(j, { ...s, request: s.request }))) return;
  steps.delete(p.id);
  return move(p, s.back);
}

/** The requests that are not over, from finished_products(), asked for at `askedAt`. What this page knows better stays. */
export function adopt(open: readonly OpenItem[], askedAt: number): void {
  for (const [id, s] of steps) if (s.at === "stop" && s.request && s.since < askedAt && !open.some((o) => o.request === s.request?.id)) steps.delete(id);
  for (const o of open) {
    const s = steps.get(o.id), j = job(o, o.back);
    if (s && (s.at === "busy" || s.since > askedAt || s.request?.id === o.request)) continue;
    const request = { id: o.request, status: o.status };
    if (o.status !== "in_progress") put(j, { at: "stop", say: statusSay(o.status, o.last_error, o.back, true, o.waits), request });
    else { going(j, request); void read(o.request).then((row) => settle(j, o.request, row)); }
  }
  ring();
}
