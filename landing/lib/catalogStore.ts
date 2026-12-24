// The whole catalogue, on this phone (docs/performance/ROCKET.md, section 3).
//
// About 690 products are 55 KB on the way and the server is a second away. So
// the browser holds all of them: shown at once from the last visit, refreshed
// behind, and every category, price range and search is answered right here
// (lib/catalogQuery.ts). This file knows when to ask, what to keep, and whose it
// is. What to ask is in lib/bootstrap.ts, who is signed in in lib/identity.ts.
//
// The one answer of a signed-in user brings his identity, his prices, his
// discount, the shop's settings and the products. They change on the screen in
// one step, so a price is never the product of two different answers.

import { useEffect, useSyncExternalStore } from "react";
import { askMember, askPublic, toProfile, toRow, type Answer, type CatalogRow, type Category, type Meanwhile, type MemberAnswer, type PublicAnswer, type Row, type Settings, type Snapshot } from "./bootstrap";
import { warmSearch, whenIdle } from "./catalogQuery";
import { featureFlags } from "./featureFlags";
import { confirmIdentity, currentUid, getIdentity, healProfile, isStill, noteFailure, ring, sessionNow, subscribe, whenUserChanges } from "./identity";
import { kvDrop, kvGet, kvPut } from "./kv";
import { buildPriceMap, type PriceMap, type PriceOverrideRow } from "./pricing";
import { applySettings, askSettings } from "./siteSettings";
import { buildId } from "./siteUpdate";
import { supabase, type Profile } from "./supabaseClient";
import { discountPct } from "./ui";

export type { CatalogRow, Category, Row, Settings } from "./bootstrap";

/** Whose catalogue: /catalog and /product | /view and the home page | /prices. */
export type Scope = "member" | "public" | "prices";

export type Catalog = {
  /** loading = no rows yet. first = only the rows of the HTML. ready = all
   *  rows. error = no rows, and the server did not answer. */
  status: "loading" | "first" | "ready" | "error";
  rows: readonly CatalogRow[];
  byId: ReadonlyMap<string, CatalogRow>;
  categories: readonly Category[];
  total: number;
  /** Of the SAME answer as the rows. Empty and 0 on the public pages, where
   *  row.price is already the final price. */
  priceMap: PriceMap;
  discount: number;
  /** The server confirmed it since this page was loaded. */
  fresh: boolean;
  confirmedAt: number;
  /** The last try failed, and what is shown is more than 10 minutes old, or it is the price list without its prices. */
  offline: boolean;
};

/** What the build puts into the HTML (lib/publicProducts.ts getFirstScreen). */
export type FirstScreen = { rows: Row[]; categories: Category[]; total: number; version: string | null; builtAt: number; settings: Settings };

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** Raise it when the shape of a row or a record changes. */
const SCHEMA = 1;
/** Older prices are not shown, not even for the second until the answer. */
const KEEP_MS = 7 * 24 * 60 * MINUTE;
const MAX_LENGTH = 3_000_000;
const GIVE_UP_MS = 15 * SECOND;
/** The answer has begun: on a bad line 55 KB take their time, and a new question would start from zero. */
const FINISH_MS = 45 * SECOND;
/** After a failure. Then it waits for an occasion: the tab, the network, a page. */
const RETRY_MS = [2, 5, 15, 60].map((s) => s * SECOND);
const BASE = process.env.NEXT_PUBLIC_BASE_PATH ?? "";
const pageLoadedAt = Date.now();

const EMPTY: Catalog = {
  status: "loading", rows: [], byId: new Map(), categories: [], total: 0, priceMap: new Map(), discount: 0, fresh: false, confirmedAt: 0, offline: false,
};

/** Everything about one catalogue. A new user gets a new one, so an answer that
 *  is still on its way for the old user ends in an object nobody looks at. */
type Slot = {
  scope: Scope;
  now: Catalog;
  /** Of now.rows; sent along, so the server can say "unchanged". null = never
   *  confirmed by it (the rows of the static file on an old database). */
  version: string | null;
  overrides: PriceOverrideRow[];
  /** The version of the rows in the phone's memory. */
  kept: string | null;
  first: Catalog | null;
  users: number;
  restoring: Promise<void> | null;
  running: Promise<boolean> | null;
  again: Promise<boolean> | null;
  askedAt: number;
  failures: number;
  retry: ReturnType<typeof setTimeout> | undefined;
};
const newSlot = (scope: Scope, users = 0): Slot => ({
  scope, now: EMPTY, version: null, overrides: [], kept: null, first: null, users, restoring: null, running: null, again: null, askedAt: 0, failures: 0, retry: undefined,
});
const slots: Record<Scope, Slot> = { member: newSlot("member"), public: newSlot("public"), prices: newSlot("prices") };

const visible = () => document.visibilityState === "visible";
const sleep = (ms: number) => new Promise<void>((ok) => { setTimeout(ok, ms); });

// ------------------------------------------------- what is on the screen ---

const FIELDS = Object.keys(toRow({ id: "" })) as (keyof CatalogRow)[];
const sameRow = (a: CatalogRow, b: CatalogRow) => FIELDS.every((k) => a[k] === b[k]);

/** The new rows, but every row that did not change is the object from before, so
 *  its card is not drawn again. Nothing changed = the very same array. */
function reuse(slot: Slot, rows: CatalogRow[]): readonly CatalogRow[] {
  const old = slot.now.rows.length ? slot.now : slot.first ?? EMPTY;
  let changed = rows.length !== old.rows.length;
  const out = rows.map((r, i) => {
    const was = old.byId.get(r.id);
    const row = was && sameRow(was, r) ? was : r;
    if (row !== old.rows[i]) changed = true;
    return row;
  });
  return changed ? out : old.rows;
}
const sameText = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

type News = { version: string | null; rows?: CatalogRow[]; categories?: Category[]; overrides?: PriceOverrideRow[]; uid?: string | null; discount?: number; confirmedAt: number; fresh: boolean };

/** For `offline`. The names of the build come without prices: on the price list that is worth a word at once. */
const stale = (slot: Slot, c: Catalog) =>
  slot.failures > 0 && (Date.now() - c.confirmedAt > 10 * MINUTE || (slot.scope === "prices" && c.rows.some((r) => r.price === null)));

/** Puts an answer, or the memory, on the screen. Does not ring. */
function show(slot: Slot, news: News): void {
  const old = slot.now;
  const rows = news.rows ? reuse(slot, news.rows) : old.rows;
  const categories = news.categories && !sameText(news.categories, old.categories) ? news.categories : old.categories;
  let priceMap = old.priceMap;
  if (news.overrides) {
    slot.overrides = news.overrides;
    const next = buildPriceMap(news.overrides, news.uid ?? null);
    if (!sameText([...next], [...old.priceMap])) priceMap = next;
  }
  // "unchanged" is about the rows this tab had when it asked. Another tab may have brought newer ones since.
  if (news.rows) slot.version = news.version;
  slot.now = {
    status: "ready", rows, categories, priceMap, total: rows.length,
    byId: rows === old.rows ? old.byId : new Map(rows.map((r) => [r.id, r])),
    discount: news.discount ?? old.discount,
    fresh: news.fresh, confirmedAt: news.confirmedAt, offline: false,
  };
  if (!news.fresh && stale(slot, slot.now)) slot.now.offline = true; // the file of the build may come after the bad news
  if (rows !== old.rows && slot.users > 0) warmSearch(rows);
}

const NO_MORE = toRow({ id: "" });
const firsts = new WeakMap<FirstScreen, Catalog>();
/** The rows of the HTML as a catalogue. The same object every time: React asks often. */
function fromFirst(f: FirstScreen | undefined): Catalog {
  if (!f?.rows.length) return EMPTY;
  let c = firsts.get(f);
  if (!c) {
    const rows = f.rows.map((r): CatalogRow => ({ ...NO_MORE, ...r }));
    c = { ...EMPTY, status: "first", rows, byId: new Map(rows.map((r) => [r.id, r])), categories: f.categories, total: f.total, confirmedAt: f.builtAt };
    firsts.set(f, c);
  }
  return c;
}

// ------------------------------------------------ the memory of the phone ---

type RowsRecord = { schema: number; version: string; text: string };
type MetaRecord = { schema: number; version: string; confirmedAt: number; uid: string | null; overrides: PriceOverrideRow[]; discount: number };

/** The last visit. Also used when another tab got a newer answer. */
async function restore(slot: Slot): Promise<void> {
  const { scope } = slot;
  const uid = scope === "public" ? null : currentUid();
  const [r, m] = (await kvGet([`rows:${scope}`, `meta:${scope}`])) as [RowsRecord | undefined, MetaRecord | undefined];
  if (!r && !m) return;
  try {
    // Both records, of one version, of this user, and not from the future.
    if (!r || !m || r.schema !== SCHEMA || m.schema !== SCHEMA || r.version !== m.version || (m.uid !== uid && !(scope === "prices" && m.uid === null))) throw new Error("not ours");
    const { version, confirmedAt, overrides, discount } = m;
    const age = Date.now() - confirmedAt;
    if (!(age > -MINUTE && age < KEEP_MS)) throw new Error("too old");
    const { rows, categories } = JSON.parse(r.text) as { rows: CatalogRow[]; categories: Category[] };
    if (!Array.isArray(rows) || !Array.isArray(categories) || !Array.isArray(overrides)) throw new Error("damaged");
    slot.kept = version;
    // The server may have been faster than the phone's own memory.
    if (slot !== slots[scope] || confirmedAt <= slot.now.confirmedAt || (uid && !isStill(uid))) return;
    show(slot, { version, rows: rows.map((x) => toRow(x)), categories, overrides, uid, discount, confirmedAt, fresh: confirmedAt >= pageLoadedAt });
    ring();
  } catch {
    forget(slot);
  }
}
const restored = (slot: Slot) => (slot.restoring ??= restore(slot));

function forget(slot: Slot): void {
  slot.kept = null;
  void kvDrop((k) => k === `rows:${slot.scope}` || k === `meta:${slot.scope}`);
}

/** After an answer, when there is time. The rows only when they changed. */
function keep(slot: Slot, uid: string | null): void {
  whenIdle(() => {
    const { scope, now, version, overrides } = slot;
    if (!version || slot !== slots[scope] || (uid && !isStill(uid))) return;
    const meta: MetaRecord = { schema: SCHEMA, version, confirmedAt: now.confirmedAt, uid, overrides, discount: now.discount };
    const records: [string, unknown][] = [[`meta:${scope}`, meta]];
    if (slot.kept !== version) {
      const text = JSON.stringify({ rows: now.rows, categories: now.categories });
      if (text.length > MAX_LENGTH) return forget(slot);
      records.push([`rows:${scope}`, { schema: SCHEMA, version, text } satisfies RowsRecord]);
    }
    void kvPut(records).then((ok) => {
      if (!ok) return;
      slot.kept = version;
      channel?.postMessage({ scope, version });
    });
  });
}

/** Every public product as of the last deploy, from the CDN: without prices, and
 *  much closer than the server. null = not there. */
async function readFile(slot: Slot): Promise<FirstScreen | null> {
  if (!featureFlags.ff_products_in_html) return null;
  try {
    const r = await fetch(`${BASE}/public-catalog.json?b=${buildId()}`);
    const f = (await r.json()) as FirstScreen;
    if (!Array.isArray(f.rows) || !f.rows.length) return null;
    if (!slot.now.rows.length && !slot.now.fresh) {
      // The version is of the list without prices; /prices needs them anyway.
      show(slot, { version: slot.scope === "public" ? f.version : null, rows: f.rows.map((x) => toRow(x)), categories: f.categories, confirmedAt: f.builtAt, fresh: false });
      applySettings(f.settings, f.builtAt);
      ring();
    }
    return f;
  } catch { return null; } // no network either: the server's answer comes when it comes
}

// ------------------------------------------------------ asking the server ---

const news = (s: Snapshot): Pick<News, "version" | "rows" | "categories"> =>
  s.unchanged ? { version: s.version } : { version: s.version, rows: s.rows, categories: s.categories };

/** Asks with the token he has now. One that the server refuses is renewed once.
 *  If that fails too, the library has either ended the session (then he is signed
 *  out) or has no network. */
async function withToken<T>(ask: (token: string) => Promise<Answer<T>>, uid: string, signal: AbortSignal): Promise<Answer<T>> {
  const none: Answer<T> = { ok: false, why: "none" };
  let s = await sessionNow();
  // Never without his own token: the answer would be about somebody else.
  if (signal.aborted || s?.user.id !== uid) return none;
  const a = await ask(s.access_token);
  if (a.ok || a.why !== "token" || signal.aborted) return a;
  s = (await supabase.auth.refreshSession()).data.session;
  return signal.aborted || s?.user.id !== uid ? none : ask(s.access_token);
}

/** Profile rows made in this page. One try: if the database keeps saying that
 *  there is none, he is still a customer on this screen. */
const healed = new Map<string, Profile>();

async function memberAnswer(slot: Slot, signal: AbortSignal, begun: () => void): Promise<boolean> {
  const uid = currentUid();
  if (!uid) return false;
  // Nothing is known about him here (he signs in right now): nothing to look for.
  if (getIdentity().phase !== "new") await Promise.race([restored(slot), sleep(400)]);
  const a: Answer<MemberAnswer> = await withToken((token) => askMember(uid, token, slot.version, signal, begun), uid, signal);
  if (!a.ok || signal.aborted || slot !== slots.member || !isStill(uid)) return false;
  const d = a.data;
  let profile = d.profile ?? healed.get(uid);
  if (!profile) {
    profile = toProfile(await healProfile(uid));
    if (signal.aborted || slot !== slots.member || !isStill(uid)) return false;
    healed.set(uid, profile);
    // Once more, for what the database itself filled in for a new customer.
    void refreshCatalog("member", true);
  }
  confirmIdentity(uid, { profile, staff: d.staff, quotes: d.quotes });
  applySettings(d.settings);
  show(slot, { ...news(d.snapshot), overrides: d.overrides, uid, discount: discountPct(profile.discount_percent), confirmedAt: Date.now(), fresh: true });
  ring();
  keep(slot, uid);
  return true;
}

async function publicAnswer(slot: Slot, signal: AbortSignal, begun: () => void): Promise<boolean> {
  const prices = slot.scope === "prices";
  await Promise.race([restored(slot), sleep(400)]);
  const meanwhile: Meanwhile = { begun };
  if (!slot.now.rows.length) {
    const file = readFile(slot);
    // A file without a version: the build did not find the new function.
    meanwhile.absent = new Promise((ok) => { void file.then((f) => { if (f && !f.version) ok(); }); });
    // Its version makes the server's answer small. With prices there is none to wait for.
    if (!prices) await Promise.race([file, sleep(1500)]);
  }
  // The old calls bring the prices in parts: into the names that are here already.
  if (prices) meanwhile.onPart = (part) => {
    if (signal.aborted || slot.now.status !== "ready") return;
    const priced = new Map(part.map((r) => [r.id, r]));
    show(slot, { version: null, rows: slot.now.rows.map((r) => priced.get(r.id) ?? r), confirmedAt: slot.now.confirmedAt, fresh: false });
    ring();
  };
  const ask = (token: string | null) => askPublic(prices, token, slot.version, signal, meanwhile);
  // The price list is the same for everybody, so nobody waits for a token to be renewed. Only where it is closed to
  // guests he says who he is, and what comes then is kept as his.
  let a: Answer<PublicAnswer> = await ask(null);
  const uid = prices && !a.ok && a.why === "closed" ? currentUid() : null;
  if (uid && !signal.aborted) a = await withToken(ask, uid, signal);
  if (signal.aborted) return false;
  if (!a.ok) {
    if (a.why !== "closed") return false;
    // The owner closed the price list: nothing of it stays here.
    forget(slot);
    slot.version = null;
    slot.now = { ...EMPTY, status: "error", fresh: true, confirmedAt: Date.now() };
    ring();
    return true;
  }
  applySettings(a.data.settings);
  show(slot, { ...news(a.data.snapshot), confirmedAt: Date.now(), fresh: true });
  ring();
  keep(slot, uid);
  return true;
}

function failed(slot: Slot): void {
  if (slot !== slots[slot.scope] || (slot.scope === "member" && !currentUid())) return;
  if (slot.scope === "member") noteFailure();
  const wait = RETRY_MS[slot.failures++];
  const shown = slot.now.rows.length ? slot.now : slot.first;
  const offline = !!shown && stale(slot, shown);
  if (!shown) slot.now = { ...EMPTY, status: "error" };
  else if (shown !== slot.now || shown.offline !== offline) slot.now = { ...shown, offline };
  ring();
  if (wait) slot.retry = setTimeout(() => { if (visible()) void ensure(slot, 0); }, wait);
}

function ask(slot: Slot): Promise<boolean> {
  clearTimeout(slot.retry);
  slot.askedAt = Date.now();
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  let end = () => {};
  const tooLong = new Promise<boolean>((ok) => { end = () => { stop.abort(); ok(false); }; timer = setTimeout(end, GIVE_UP_MS); });
  const begun = () => { clearTimeout(timer); timer = setTimeout(end, FINISH_MS); };
  const answer = (slot.scope === "member" ? memberAnswer : publicAnswer)(slot, stop.signal, begun);
  const run = Promise.race([answer, tooLong]).catch(() => false).then((ok) => {
    clearTimeout(timer);
    slot.running = null;
    if (ok) slot.failures = 0;
    else failed(slot);
    return ok;
  });
  return (slot.running = run);
}

/** Less than `ms` ago. A time in the future is a clock that was set back. */
const within = (ms: number, at: number) => { const age = Date.now() - at; return age >= 0 && age < ms; };

/** Asks unless it was confirmed less than `maxAge` ago. One call at a time. */
function ensure(slot: Slot, maxAge: number): Promise<boolean> {
  if (slot.running) return slot.running;
  if (slot.now.fresh && within(maxAge, slot.now.confirmedAt)) return Promise.resolve(true);
  return ask(slot);
}

// ------------------------------------------------------------ for pages ---

export function getCatalog(scope: Scope): Catalog {
  return slots[scope].now;
}

/** true = the server answered. `force`: also when it was confirmed a moment ago.
 *  A call that already runs may be from before the change, so another one follows it. */
export function refreshCatalog(scope: Scope, force = false): Promise<boolean> {
  const slot = slots[scope];
  if (!force) return ensure(slot, 10 * SECOND);
  if (slot.running) return (slot.again ??= slot.running.then(() => { slot.again = null; return slots[scope].running ?? ask(slots[scope]); }));
  if (slot.now.status === "error") { slot.now = EMPTY; ring(); } // "try again" was pressed: show that something happens
  return ask(slot);
}

const onHome = () => window.location.pathname === `${BASE}/`;

/** What useCatalog() does while a page is open. Returns the way out. */
export function openCatalog(scope: Scope, first?: FirstScreen): () => void {
  const slot = slots[scope];
  slot.users++;
  if (first?.rows.length) {
    slot.first ??= fromFirst(first);
    if (applySettings(first.settings, first.builtAt)) ring();
  }
  warmSearch(slot.now.rows);
  // He may come from a screen where he changed a price.
  const go = () => { if (scope !== "member" || currentUid()) void ensure(slots[scope], 10 * SECOND); };
  if (onHome()) whenIdle(go); else go();
  return () => { slots[scope].users--; };
}

/** The catalogue of this page. Subscribes, and starts the loading.
 *  `first` = what the build put into the HTML; the first render is exactly that. */
export function useCatalog(scope: Scope, first?: FirstScreen): Catalog {
  useEffect(() => openCatalog(scope, first), [scope, first]);
  return useSyncExternalStore(
    subscribe,
    () => { const { now } = slots[scope]; return now === EMPTY ? fromFirst(first) : now; },
    () => fromFirst(first),
  );
}

// ------------------------------------------------- when to ask by itself ---

let channel: BroadcastChannel | null = null;

if (typeof window !== "undefined" && featureFlags.ff_cached_identity) {
  whenUserChanges((uid) => {
    clearTimeout(slots.member.retry);
    slots.member = newSlot("member", slots.member.users);
    if (uid) void ask(slots.member);
    // The price list may be open to one and closed to the other. The names in the HTML stay.
    clearTimeout(slots.prices.retry);
    slots.prices = { ...newSlot("prices", slots.prices.users), first: slots.prices.first };
    if (slots.prices.users) void ask(slots.prices);
  });
  // The first question leaves now, long before React has started.
  if (currentUid()) void ask(slots.member);
  const page = window.location.pathname.slice(BASE.length).replace(/\/$/, "");
  if (featureFlags.ff_local_catalog && page === "/view") void ask(slots.public);
  else if (featureFlags.ff_local_catalog && page === "/prices") void ask(slots.prices);
  // A page without any catalogue (sign-in, a product page of Google).
  else if (!currentUid() && !(onHome() && featureFlags.ff_local_catalog)) whenIdle(() => { if (!currentUid()) void askSettings(); });

  const inUse = () => Object.values(slots).filter((s) => (s.scope === "member" ? currentUid() : s.users > 0));
  const again = (maxAge: number) => {
    if (visible()) for (const s of inUse()) void ensure(s, s.failures ? 0 : maxAge);
  };
  document.addEventListener("visibilitychange", () => again(MINUTE));
  window.addEventListener("pageshow", (e) => { if (e.persisted) again(MINUTE); });
  window.addEventListener("online", () => again(MINUTE));
  setInterval(() => { if (visible()) for (const s of inUse()) if (!within(5 * MINUTE, s.askedAt)) void ensure(s, 0); }, MINUTE);

  // Another tab got newer rows: take them from the common memory.
  try {
    channel = new BroadcastChannel("kt-rocket");
    channel.onmessage = (e: MessageEvent<{ scope?: Scope; version?: string }>) => {
      const slot = e.data?.scope && slots[e.data.scope];
      if (slot && slot.now.rows.length && slot.version !== e.data.version) void restore(slot);
    };
  } catch { /* an old browser: every tab asks for itself */ }
}
