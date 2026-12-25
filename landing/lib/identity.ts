// Who is signed in, known the moment the page starts.
//
// The library (supabase-js) knows it only after it has read, and often renewed,
// the token, and the profile and the rights are one more trip to the server.
// Here the screen starts from what this phone knew last time and the server's
// answer corrects it (docs/performance/ROCKET.md, section 4). It decides what is
// SHOWN. What is ALLOWED is decided by the database at every single request.
//
// The rules that protect people who share a phone:
// * Everything kept is about one user id, and is used only for that id.
// * Signed out = the server or the library said so, or the stored session is
//   really gone. A missing network is never a sign-out.
// * Signing out first wipes and removes the session from this phone, and only
//   then tells the server. It works without a network too.

import type { AuthChangeEvent, Session } from "@supabase/supabase-js";
import { clearCatalogReturn } from "./catalogReturn";
import { featureFlags } from "./featureFlags";
import { kvDrop } from "./kv";
import { isPhoneLoginEmail } from "./phoneLogin";
import { supabase, type Profile } from "./supabaseClient";
import { adoptFormerSession, SESSION_KEY, SUPABASE_KEY, SUPABASE_URL } from "./supabaseUrl";
import { leftOnPurpose, wasHere } from "./wanted";

export type Identity = {
  /** unknown: the HTML of the build, nobody has looked yet. guest: no session.
   *  cached: signed in, shown as of the last visit. new: signed in, and nothing
   *  is known about him here. confirmed: the server answered in this page load. */
  phase: "unknown" | "guest" | "cached" | "new" | "confirmed";
  /** The same object as long as it is the same user, whatever his token does. */
  session: Session | null;
  profile: Profile | null;
  /** The answers of my_staff_access() and my_quote_access() as they came.
   *  undefined = not known. */
  staff: unknown;
  quotes: unknown;
  /** The last try to ask the server did not work. */
  error: boolean;
};

const nobody = (phase: "unknown" | "guest"): Identity => ({ phase, session: null, profile: null, staff: undefined, quotes: undefined, error: false });
/** What the server's HTML and the hydration show. Always this same object. */
export const UNKNOWN: Identity = nobody("unknown");
const GUEST: Identity = nobody("guest");

let state: Identity = UNKNOWN;
export const getIdentity = (): Identity => state;
export const currentUid = (): string | null => state.session?.user.id ?? null;

// One bell for the identity, the catalogue and the shop's settings. Whoever
// changes several of them rings once, after the last one: one new screen, never
// one with the new prices and the old discount.
const listeners = new Set<() => void>();
export function subscribe(f: () => void): () => void {
  listeners.add(f);
  return () => { listeners.delete(f); };
}
export function ring(): void {
  for (const f of [...listeners]) f();
}

/** Called when the user changed (also to nobody), before the bell. */
let onUser: (uid: string | null) => void = () => {};
export function whenUserChanges(f: (uid: string | null) => void): void {
  onUser = f;
}

// ------------------------------------------------- what this phone knows ---

/** The library uses localStorage only when it can write to it. So do we, or we
 *  would look for its session in the wrong place. */
const canStore = (() => {
  try {
    window.localStorage.setItem("kt_probe", "1");
    window.localStorage.removeItem("kt_probe");
    return true;
  } catch { return false; }
})();

/** The session the library keeps, read without waiting for the library. An
 *  expired token is still a session. null = there is none. undefined = storage
 *  is blocked: only the library knows. */
function storedSession(): Session | null | undefined {
  if (!canStore) return undefined;
  try {
    const s = JSON.parse(window.localStorage.getItem(SESSION_KEY) ?? "null") as Session | null;
    return s && s.access_token && s.refresh_token && typeof s.user?.id === "string" ? s : null;
  } catch { return null; }
}

/** The session for a request of our own, with a token that works. As long as the
 *  stored one is good nobody is asked: the library makes everything wait while it
 *  renews a token. null = nobody, or there was no network to renew it. */
export async function sessionNow(): Promise<Session | null> {
  const s = storedSession();
  if (s && (s.expires_at ?? 0) * 1000 > Date.now() + 30_000) return s;
  return (await supabase.auth.getSession()).data.session;
}

/** Is `uid` still the one who is signed in on this phone? Asked before every
 *  write of something personal: another tab may have signed him out just now. */
export function isStill(uid: string): boolean {
  if (currentUid() !== uid) return false;
  const s = storedSession();
  if (s === undefined || s?.user.id === uid) return true;
  checkSession();
  return false;
}

const CACHE_KEY = "kt_identity_v1";
/** Raise it when the shape changes: another number is as good as nothing. */
const CACHE_V = 1;
const CACHE_MS = 30 * 24 * 60 * 60_000;
type Cached = { v: number; uid: string; at: number; profile: Profile; staff: unknown; quotes: unknown };

function readCache(): Cached | null {
  try {
    const c = JSON.parse(window.localStorage.getItem(CACHE_KEY) ?? "null") as Cached | null;
    const age = Date.now() - Number(c?.at);
    // A minute of the future is a corrected clock; more than that is damage.
    const good = c && c.v === CACHE_V && typeof c.uid === "string" && age > -60_000 && age < CACHE_MS
      && c.profile?.id === c.uid && ["customer", "manager", "agent"].includes(c.profile.role);
    return good ? c : null;
  } catch { return null; }
}
function writeCache(): void {
  const uid = currentUid();
  if (!uid || !state.profile) return;
  const c: Cached = { v: CACHE_V, uid, at: Date.now(), profile: state.profile, staff: state.staff ?? null, quotes: state.quotes ?? null };
  try { window.localStorage.setItem(CACHE_KEY, JSON.stringify(c)); } catch { /* full or blocked: the next visit waits for the server */ }
}

/** Keys in the IndexedDB memory that belong to a person (lib/kv.ts). */
const isPersonal = (key: string) => key.endsWith(":member") || key.startsWith("last:");
const onWipe: ((what: "all" | "lists") => void)[] = [];
/** For whoever holds something personal in memory. "all" = the one who was signed
 *  in in this page has gone. "lists" = he is here, but lost a right. */
export function whenWiped(f: (what: "all" | "lists") => void): void {
  onWipe.push(f);
}

/**
 * Forgets the person on this phone. NOT his unfinished work (the cart, marks and
 * drafts of price quotes, counted items on their way): that exists only here and
 * waits for him. So: these keys by name, never clear(), never everything "kt_".
 */
function wipe(): void {
  wipeWebStorage();
  void kvDrop(isPersonal);
  if (state.session) for (const f of onWipe) f("all");
}
function wipeWebStorage(): void {
  const drop = (get: () => Storage, prefixes: string[]) => {
    try {
      const s = get();
      for (const k of Object.keys(s)) if (prefixes.some((p) => k.startsWith(p))) s.removeItem(k);
    } catch { /* blocked: nothing was kept */ }
  };
  drop(() => window.localStorage, [CACHE_KEY, "kt_quotes_menu:", "kt_quotes_access:"]);
  drop(() => window.sessionStorage, ["kt_quotes_asked:"]);
  clearCatalogReturn();
}

// ---------------------------------------------------- who comes and goes ---

/** Who signed out last while this page was open, here or in another tab. */
let left: { uid: string; at: number } | null = null;

function enter(session: Session): void {
  const uid = session.user.id;
  const c = readCache();
  // Nothing here says that it is his: whatever is on the phone is somebody else's.
  if (state.session || c?.uid !== uid) wipe();
  left = null;
  state = c?.uid === uid
    ? { phase: "cached", session, profile: c.profile, staff: c.staff ?? undefined, quotes: c.quotes ?? undefined, error: false }
    : { ...nobody("guest"), phase: "new", session };
  onUser(uid);
  ring();
}

function leave(): void {
  if (state === GUEST) return;
  const uid = currentUid();
  if (uid) { left = { uid, at: Date.now() }; wasHere(uid); }
  wipe();
  state = GUEST;
  onUser(null);
  ring();
}

/** This session is stored now. Only another USER is news: SIGNED_IN also comes
 *  at every return to the tab, and tokens change every hour. */
function seen(s: Session, event?: AuthChangeEvent): void {
  const uid = s.user.id;
  if (currentUid() === uid) return;
  // A token that was on its way while he signed out (in some tab, by a refresh)
  // is not a sign-in. The library checks for this itself; this is the second lock.
  // Storage blocked: only the library in this page knows the session, so a renewed token is never news from another tab.
  const late = event === "TOKEN_REFRESHED" ? (canStore ? 60_000 : Infinity) : event === "SIGNED_IN" ? 0 : 2_000;
  const ago = left ? Date.now() - left.at : -1; // below 0 = the clock was set back
  if (left?.uid === uid && ago >= 0 && ago < late) forgetSession();
  else enter(s);
}

/** Makes the screen agree with the stored session. Also at every change of page:
 *  while the library still tries to renew the token of whoever was here before,
 *  it holds back the news that somebody else signed in. */
export function checkSession(): void {
  const s = storedSession();
  if (s) seen(s);
  else if (s === null) leave();
}

/**
 * The stored session decides, not the one in the event: events of other tabs can
 * arrive late, when somebody else is already signed in. And "no session" is also
 * what the library says when it only could not renew the token: as long as the
 * session is stored he is signed in, and has no network.
 * Never awaits anything: the library's sign-in waits for this function.
 */
function onAuthEvent(event: AuthChangeEvent, inEvent: Session | null): void {
  const stored = storedSession();
  const s = stored === undefined ? inEvent : stored;
  if (!s?.user?.id) { leave(); return; }
  seen(s, event);
  if (!inEvent && event !== "SIGNED_OUT") noteFailure();
}

function forgetSession(): void {
  // Also when nothing can be written: a full storage still holds the old one.
  try { window.localStorage.removeItem(SESSION_KEY); } catch { /* blocked */ }
  // Then the library has the session in its own memory.
  if (!canStore) void supabase.auth.signOut({ scope: "local" }).catch(() => {});
}

/** Ends this session on the server, and no other: who signs out on his phone stays signed in on the computer in his shop.
 *  (For a phone that was lost there is a new password: it ends every session but the one it is set in.)
 *  Not through the library: with an old token and no network it tries for half a
 *  minute, and would then end the session of whoever signed in meanwhile. */
async function revoke(s: Session): Promise<void> {
  const post = (path: string, token: string | null, body: unknown = {}) => fetch(`${SUPABASE_URL}/auth/v1/${path}`, {
    method: "POST", keepalive: true, body: JSON.stringify(body),
    headers: { apikey: SUPABASE_KEY, "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  let token = s.access_token;
  if ((s.expires_at ?? 0) * 1000 < Date.now() + 10_000) {
    const r = await post("token?grant_type=refresh_token", null, { refresh_token: s.refresh_token });
    token = ((await r.json()) as { access_token?: string }).access_token ?? token;
  }
  await post("logout?scope=local", token);
}

/** Signs out: this phone first, at once and in any case; the server after it. */
export function signOut(): void {
  leftOnPurpose();
  const s = storedSession();
  forgetSession();
  leave();
  // A tab that was opened before this way of signing out existed listens to the library only.
  try { const c = new BroadcastChannel(SESSION_KEY); c.postMessage({ event: "SIGNED_OUT", session: null }); c.close(); } catch { /* an old browser */ }
  if (s) void revoke(s).catch(() => { /* no network: the token is gone from this phone, and nobody else has it */ });
}

// --------------------------------------------------- the server's answer ---

/** Something he could do and now cannot. */
const lost = (before: unknown, after: unknown): boolean =>
  !!before && typeof before === "object" && Object.entries(before).some(([k, v]) => v === true && (after as Record<string, unknown> | null)?.[k] !== true);
/** An answer of my_quote_access(): may he see the price quotes? */
export const seesQuotes = (quotes: unknown): boolean => (quotes as { view?: unknown } | null | undefined)?.view === true;
/** The old value when the new one says the same, so nothing is drawn again. */
const keep = <T,>(before: T, after: T): T => (JSON.stringify(before) === JSON.stringify(after) ? before : after);

/** The server's answer about `uid`. Does not ring: the caller does, after the
 *  prices of the same answer are in place. */
export function confirmIdentity(uid: string, a: { profile: Profile; staff: unknown; quotes: unknown }): void {
  if (currentUid() !== uid) return;
  const was = state;
  // undefined = that part did not answer this time.
  const staff = a.staff === undefined ? was.staff : keep(was.staff, a.staff);
  // A "no" of his last visit is then not known either: the owner may have let him in, and the quotes screen asks by itself.
  const quotes = a.quotes === undefined ? (seesQuotes(was.quotes) ? was.quotes : undefined) : keep(was.quotes, a.quotes);
  const profile = keep<Profile | null>(was.profile, a.profile) ?? a.profile;
  if (was.phase !== "confirmed" || was.error || was.staff !== staff || was.quotes !== quotes || was.profile !== profile) {
    state = { ...was, phase: "confirmed", profile, staff, quotes, error: false };
  }
  // Lists he saw with a right he no longer has.
  if (lost(was.staff, staff) || lost(was.quotes, quotes) || (was.profile && was.profile.role !== profile.role && was.profile.role !== "customer")) {
    void kvDrop((k) => k.startsWith("last:"));
    for (const f of onWipe) f("lists");
  }
  writeCache();
}

/** The server did not answer: he stays who he is, and whoever asked tries again. */
export function noteFailure(): void {
  if (state.session && !state.error) state = { ...state, error: true };
}

/** Signed in, but there is no profile row (an old account, or a sign-up that was
 *  cut off): make it from what he typed when he signed up, so that he is known on
 *  his orders. Only after an answer that said so, never after an error: that once
 *  made a manager a customer. */
export async function healProfile(uid: string): Promise<Profile> {
  // No answer about him: the session has the same words, as of the sign-in.
  const user = (await supabase.auth.getUser()).data.user ?? state.session?.user;
  const meta = (user?.user_metadata ?? {}) as Record<string, string>;
  const fresh = {
    id: uid,
    email: isPhoneLoginEmail(user?.email) ? "" : (user?.email ?? ""),
    full_name: meta.full_name ?? "",
    business_name: meta.business_name ?? "",
    phone: meta.phone ?? "",
    vat_number: meta.vat_number ?? "",
    role: "customer" as const,
  };
  const { data } = await supabase.from("profiles").insert(fresh).select("*").maybeSingle();
  return (data as Profile | null) ?? fresh;
}

// ----------------------------------------------------------------- start ---

if (typeof window !== "undefined" && featureFlags.ff_cached_identity) {
  adoptFormerSession();
  const s = storedSession();
  if (s) {
    enter(s);
  } else if (s === null) {
    state = GUEST;
    // His session ended while no page was open: what is left of him goes too.
    wipeWebStorage();
    setTimeout(() => { if (state === GUEST) void kvDrop(isPersonal); }, 3000);
  }
  supabase.auth.onAuthStateChange(onAuthEvent);
  window.addEventListener("storage", (e) => { if (e.key === SESSION_KEY || e.key === null) checkSession(); });
  // A page out of the back/forward cache, or a tab that slept, missed the events.
  window.addEventListener("pageshow", (e) => { if (e.persisted) checkSession(); });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") checkSession(); });
} else if (typeof window !== "undefined") {
  // Switched off: nobody would wipe what the new way kept about people.
  setTimeout(() => {
    try { window.localStorage.removeItem(CACHE_KEY); } catch { /* blocked */ }
    void kvDrop(isPersonal);
  }, 3000);
}
