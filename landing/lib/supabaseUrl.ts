// Which Supabase project the site talks to: the ONE place that says it. The
// client, photos, sign-up, the build scripts and the preconnects read it from
// here (docs/performance/MOVE-TO-FRANKFURT.md, part 1).
//
// No React and no supabase-js in this file: the server part, the build scripts
// and the unit tests import it as well.
//
// scripts/move/switch-site.mjs rewrites the address, the key, the region and
// FORMER_REF by their text. Keep each of them written once, in this form.

import type { FunctionRegion } from "@supabase/supabase-js";

export const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || "https://vpfyrbkczmdkbzezwwpb.supabase.co";

/** The publishable key is made to be shipped to the browser; all access is
 *  enforced in the database by Row Level Security. Safe to commit. */
export const SUPABASE_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "sb_publishable_Xvy7f6A84vziPUG_1QoQ-g_5CA72q_h";

/** Where the database is. An edge function that asks it many times must run
 *  next to it: left alone it starts near the phone and travels for every query. */
export const SUPABASE_REGION = "eu-central-1" as FunctionRegion;

/** The project the site used before. Whoever was signed in there stays signed
 *  in: his session is taken over once (adoptFormerSession). null = none. */
export const FORMER_REF: string | null = "mcdchalyzeqjkkgfeznd";

const sessionKey = (ref: string) => `sb-${ref}-auth-token`;

/** The localStorage key under which supabase-js keeps the signed-in session
 *  (it builds the same name from the address). */
export const SESSION_KEY = sessionKey(new URL(SUPABASE_URL).hostname.split(".")[0]);

/** The same session, but long expired, so the library renews it before the first
 *  request: the new project refuses the old access token. Not 0, which it reads
 *  as "never". null = the text is not a session. */
function toRenew(text: string): string | null {
  try {
    const session = JSON.parse(text) as { access_token?: unknown; refresh_token?: unknown } | null;
    if (typeof session?.access_token !== "string" || typeof session.refresh_token !== "string") return null;
    return JSON.stringify({ ...session, expires_at: 1 });
  } catch { return null; }
}

/**
 * After a move to another project the phone still holds the session under the
 * old project's name, and the refresh token in it is valid in the new one too.
 * Call it BEFORE anything reads SESSION_KEY; calling it again does no harm.
 */
export function adoptFormerSession(former: string | null = FORMER_REF): void {
  if (!former || sessionKey(former) === SESSION_KEY) return;
  try {
    const { localStorage } = window;
    const old = localStorage.getItem(sessionKey(former));
    if (old === null) return;
    const session = localStorage.getItem(SESSION_KEY) === null ? toRenew(old) : null;
    if (session) {
      // First the new name, then the old one away: another tab that opens in the
      // same moment must find one of the two, or it asks him to sign in.
      try {
        localStorage.setItem(SESSION_KEY, session);
      } catch { // full: once the old one is gone there is room for the same text
        localStorage.removeItem(sessionKey(former));
        localStorage.setItem(SESSION_KEY, session);
      }
    }
    localStorage.removeItem(sessionKey(former)); // also a broken one, so it cannot come back
  } catch { /* the server, or blocked storage: he signs in again */ }
}
