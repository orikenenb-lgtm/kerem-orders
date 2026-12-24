"use client";

// Who is signed in, for every page. The screen opens from what this phone knew
// last time (lib/identity.ts) and the server's answer, which comes together with
// the catalogue (lib/catalogStore.ts), corrects it.

import { createContext, useContext, useEffect, useSyncExternalStore, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import type { Session } from "@supabase/supabase-js";
import LegacyAuthProvider from "./authLegacy";
import { refreshCatalog } from "./catalogStore";
import { featureFlags } from "./featureFlags";
import { checkSession, getIdentity, seesQuotes, signOut, subscribe, UNKNOWN, type Identity } from "./identity";
import type { Profile } from "./supabaseClient";
import { parseStaffAccess, type StaffAccess } from "./staffAccess";

export type AuthValue = {
  /** Changes only when the USER changes, not at the hourly token refresh. Never
   *  take the token from here: supabase-js sends the fresh one by itself. */
  session: Session | null;
  profile: Profile | null;
  /** We do not know yet who this is. False as soon as the last visit's answer
   *  can be shown; whatever changed since then corrects itself. */
  loading: boolean;
  /** The server confirmed the profile and the rights since this page was loaded. */
  confirmed: boolean;
  isManager: boolean;
  /** Sales agent: may set a customer's discount up to their OWN ceiling, and
   *  nothing else. Deliberately NOT a weaker manager — every manager-only
   *  screen keeps checking isManager. */
  isAgent: boolean;
  /** Stock-count / team capabilities from my_staff_access() (null = none).
   *  Mirrors the server for showing and hiding; the server still checks. */
  staff: StaffAccess | null;
  /** May he see the price quotes? For the links to them only. */
  seesQuotes: boolean;
  /** The answer of my_quote_access() as it came (parseQuoteAccess reads it).
   *  undefined = not known yet. */
  quotesRaw: unknown;
  refreshProfile: () => Promise<void>;
  signOut: () => Promise<void>;
};

/** Only for lib/authLegacy.tsx. */
const AuthContext = createContext<AuthValue>({
  session: null,
  profile: null,
  loading: true,
  confirmed: false,
  isManager: false,
  isAgent: false,
  staff: null,
  seesQuotes: false,
  quotesRaw: undefined,
  refreshProfile: async () => {},
  signOut: async () => {},
});

const refreshProfile = async () => { await refreshCatalog("member", true); };
const signOutNow = async () => { signOut(); };

function toAuth(who: Identity): AuthValue {
  const isManager = who.profile?.role === "manager";
  return {
    session: who.session,
    profile: who.profile,
    loading: who.phase === "unknown" || who.phase === "new",
    confirmed: who.phase === "confirmed",
    isManager,
    isAgent: who.profile?.role === "agent",
    staff: who.profile ? parseStaffAccess(who.staff, isManager) : null,
    seesQuotes: featureFlags.ff_quotes && (isManager || seesQuotes(who.quotes)),
    quotesRaw: who.quotes,
    refreshProfile,
    signOut: signOutNow,
  };
}

/** The HTML of the build knows nobody, and the first render must equal it. React
 *  draws the real answer right after that. */
const NOBODY_YET = toAuth(UNKNOWN);
/** One object for one identity: React compares it at every render. */
let known = { who: UNKNOWN, auth: NOBODY_YET };
function getAuth(): AuthValue {
  const who = getIdentity();
  if (known.who !== who) known = { who, auth: toAuth(who) };
  return known.auth;
}
/** Every component asks by itself, and no context hands it down: the answer changes
 *  right after the first render, when Next still has borders in the page that are not
 *  hydrated. A new context value goes over all of them, and then React throws the whole
 *  drawing away and begins again: 25 ms on a phone, at every page load. */
const useKnownAuth = (): AuthValue => useSyncExternalStore(subscribe, getAuth, () => NOBODY_YET);

function CheckSession() {
  const path = usePathname();
  useEffect(checkSession, [path]);
  return null;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  return featureFlags.ff_cached_identity
    ? <><CheckSession />{children}</>
    : <LegacyAuthProvider context={AuthContext}>{children}</LegacyAuthProvider>;
}

export const useAuth: () => AuthValue = featureFlags.ff_cached_identity ? useKnownAuth : () => useContext(AuthContext);
