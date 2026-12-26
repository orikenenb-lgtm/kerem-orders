"use client";

// The sign-in provider from before the Rocket round (docs/performance/ROCKET.md):
// every page waits until the profile and the staff rights have answered.
// Used when ff_cached_identity is off; lib/auth.tsx chooses.

import { clearCatalogReturn } from "./catalogReturn";
import { useEffect, useState, type Context, type ReactNode } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase, type Profile } from "./supabaseClient";
import { isPhoneLoginEmail } from "./phoneLogin";
import { parseStaffAccess } from "./staffAccess";
import { featureFlags } from "./featureFlags";
import { leftOnPurpose } from "./wanted";
import type { AuthValue } from "./auth";

/** The answer of my_quote_access().view, once per user and page load. */
const quoteViewAsked = new Map<string, Promise<boolean | null>>();
const quoteHintKey = (uid: string) => `kt_quotes_menu:${uid}`;
const quoteAskedKey = (uid: string) => `kt_quotes_asked:${uid}`;

/** May this person see the price quotes? Asked as the site header did it before:
 *  a manager always may; everyone else is asked about once per browser tab, and
 *  on every page load when he is staff, on the quotes screen, or was let in here before. */
function useQuotesLink(uid: string | null, isManager: boolean, isStaff: boolean): boolean {
  const [seen, setSeen] = useState<{ uid: string; view: boolean } | null>(null);
  useEffect(() => {
    if (!featureFlags.ff_quotes || !uid || isManager) return;
    let live = true;
    const key = quoteHintKey(uid);
    let hint = false;
    try { hint = window.localStorage.getItem(key) === "1"; } catch { /* storage blocked */ }
    if (!isStaff && !hint && !/\/admin\/quotes\/?$/.test(window.location.pathname)) {
      try {
        if (window.sessionStorage.getItem(quoteAskedKey(uid)) === "1") return;
        window.sessionStorage.setItem(quoteAskedKey(uid), "1");
      } catch { return; /* cannot remember it: do not ask on every page */ }
    }
    let ask = quoteViewAsked.get(uid);
    if (!ask) {
      ask = Promise.resolve(supabase.rpc("my_quote_access")).then(
        ({ data, error }) => (error ? null : (data as { view?: unknown } | null)?.view === true), () => null);
      quoteViewAsked.set(uid, ask);
    }
    void ask.then((view) => {
      if (view === null) quoteViewAsked.delete(uid); // no answer: ask again on the next screen
      else try { if (view) window.localStorage.setItem(key, "1"); else window.localStorage.removeItem(key); } catch { /* storage blocked */ }
      if (live) setSeen({ uid, view: view ?? hint });
    });
    return () => { live = false; };
  }, [uid, isManager, isStaff]);
  return featureFlags.ff_quotes && !!uid && (isManager || (seen?.uid === uid && seen.view));
}

/** Keep the SAME session object when nothing that matters changed. Supabase
 *  re-emits SIGNED_IN with a brand-new (but identical) session every time the
 *  tab becomes visible again; handing React a new object re-ran every effect
 *  keyed on the session — the catalogue re-fetched its data and the product
 *  page flashed a loader and reset the chosen quantity after a customer simply
 *  switched apps and came back. A real change (token refresh, another user,
 *  sign-out) still propagates, because the token or the user id differs. */
function sameSessionOr(prev: Session | null, next: Session | null): Session | null {
  if (prev && next && prev.access_token === next.access_token && prev.user?.id === next.user?.id) return prev;
  return next;
}

export default function LegacyAuthProvider({ children, context: AuthContext }: { children: ReactNode; context: Context<AuthValue> }) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  // `sessionResolved` flips true only once the INITIAL session has actually been
  // read. `loading` must stay true until then, otherwise route guards see
  // (!loading && !session) and bounce a logged-in user to /login on refresh.
  const [sessionResolved, setSessionResolved] = useState(false);
  const [loading, setLoading] = useState(true);
  // Raw my_staff_access() answer for the current user (undefined = not asked
  // / failed). Parsed at render time so the manager fallback follows the profile.
  const [staffRaw, setStaffRaw] = useState<unknown>(undefined);

  useEffect(() => {
    let active = true;
    supabase.auth.getSession().then(({ data }) => {
      if (!active) return;
      setSession((prev) => sameSessionOr(prev, data.session));
      setSessionResolved(true);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_event, s) => {
      setSession((prev) => sameSessionOr(prev, s));
      setSessionResolved(true);
      // Here a phone has one cart, and it is his who is signed in. Noted, or it would go to the one from before when
      // ff_cached_identity comes back (kt_cart_owner, lib/cartStore.ts).
      if (s) try { window.localStorage.setItem("kt_cart_owner", s.user.id); } catch { /* storage blocked */ }
    });
    return () => {
      active = false;
      sub.subscription.unsubscribe();
    };
  }, []);

  const loadProfile = async (uid: string | undefined) => {
    if (!uid) {
      setProfile(null);
      return;
    }
    const { data, error } = await supabase
      .from("profiles")
      .select("*")
      .eq("id", uid)
      .maybeSingle();
    if (data) {
      setProfile(data as Profile);
      return;
    }
    if (error) {
      // Transient READ failure (network blip / timeout) — NOT a missing row.
      // Keep whatever profile we already have and bail: rebuilding one here
      // would hardcode role:"customer" and demote a manager mid-session.
      return;
    }
    // Self-heal: the user exists but has no profile row (e.g. an old account or
    // a hiccup during signup). Create it from the auth user's metadata so the
    // customer is always identified on orders.
    const { data: u } = await supabase.auth.getUser();
    const meta = (u?.user?.user_metadata ?? {}) as Record<string, string>;
    const fresh = {
      id: uid,
      email: isPhoneLoginEmail(u?.user?.email) ? "" : (u?.user?.email ?? ""),
      full_name: meta.full_name ?? "",
      business_name: meta.business_name ?? "",
      phone: meta.phone ?? "",
      vat_number: meta.vat_number ?? "",
      role: "customer" as const,
    };
    const { data: inserted } = await supabase
      .from("profiles")
      .insert(fresh)
      .select("*")
      .maybeSingle();
    setProfile((inserted as Profile) ?? (fresh as Profile));
  };

  // Wait for the initial session to resolve before touching `loading`, and keep
  // it true until the profile (and thus the role) is settled too.
  useEffect(() => {
    if (!sessionResolved) return;
    let active = true;
    (async () => {
      setLoading(true);
      setStaffRaw(undefined);
      const uid = session?.user?.id;
      // One extra request per signed-in user, in parallel with the profile.
      const staffReq = uid
        ? Promise.resolve(supabase.rpc("my_staff_access")).then(
            ({ data, error }) => (error ? undefined : data as unknown),
            () => undefined,
          )
        : Promise.resolve(undefined);
      const [, staffData] = await Promise.all([loadProfile(uid), staffReq]);
      if (active) {
        setStaffRaw(staffData);
        setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [sessionResolved, session?.user?.id]);

  const isManager = profile?.role === "manager";
  const staff = profile ? parseStaffAccess(staffRaw, isManager) : null;
  const seesQuotes = useQuotesLink(loading ? null : session?.user?.id ?? null, isManager, !!staff?.view);

  const value: AuthValue = {
    session,
    profile,
    loading,
    isManager,
    isAgent: profile?.role === "agent",
    staff,
    confirmed: !loading && !!session,
    seesQuotes,
    quotesRaw: undefined, // the quotes screens ask by themselves, as before
    refreshProfile: () => loadProfile(session?.user?.id),
    signOut: async () => {
      leftOnPurpose();
      await supabase.auth.signOut({ scope: "local" }); // this phone, as in lib/identity.ts
      // The catalogue's saved view (filters / search text) never outlives the account.
      clearCatalogReturn();
      setProfile(null);
      setStaffRaw(undefined);
    },
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
