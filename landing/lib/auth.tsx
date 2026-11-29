"use client";

import { clearCatalogReturn } from "./catalogReturn";
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase, type Profile } from "./supabaseClient";
import { isPhoneLoginEmail } from "./phoneLogin";
import { parseStaffAccess, type StaffAccess } from "./staffAccess";

type AuthValue = {
  session: Session | null;
  profile: Profile | null;
  loading: boolean;
  isManager: boolean;
  /** Sales agent: may set a customer's discount up to their OWN ceiling, and
   *  nothing else. Deliberately NOT a weaker manager — every manager-only
   *  screen keeps checking isManager. */
  isAgent: boolean;
  /** Stock-count / team capabilities from my_staff_access() (null = none).
   *  Mirrors the server for showing and hiding; the server still checks. */
  staff: StaffAccess | null;
  refreshProfile: () => Promise<void>;
  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthValue>({
  session: null,
  profile: null,
  loading: true,
  isManager: false,
  isAgent: false,
  staff: null,
  refreshProfile: async () => {},
  signOut: async () => {},
});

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

export function AuthProvider({ children }: { children: ReactNode }) {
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

  const value: AuthValue = {
    session,
    profile,
    loading,
    isManager: profile?.role === "manager",
    isAgent: profile?.role === "agent",
    staff: profile ? parseStaffAccess(staffRaw, profile.role === "manager") : null,
    refreshProfile: () => loadProfile(session?.user?.id),
    signOut: async () => {
      await supabase.auth.signOut();
      // The catalogue's saved view (filters / search text) never outlives the account.
      clearCatalogReturn();
      setProfile(null);
      setStaffRaw(undefined);
    },
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);
