import { createClient } from "@supabase/supabase-js";
import { adoptFormerSession, SUPABASE_KEY, SUPABASE_URL } from "./supabaseUrl";

let saving = 0;
let savedAt = 0;
/** fetch, but it knows when something may be on its way to the database. Not
 *  before the person touched the page: until then a page only reads. */
export const watchedFetch: typeof fetch = async (input, init) => {
  const reads = !init?.method || init.method === "GET" || init.method === "HEAD";
  if (reads || navigator.userActivation?.hasBeenActive === false) return fetch(input, init);
  saving++;
  try {
    return await fetch(input, init);
  } finally {
    saving--;
    savedAt = Date.now();
  }
};
/** True also for a moment afterwards: an order is written in several steps, and
 *  a page that reloads itself between two of them would cut it in half. */
export const isSaving = () => saving > 0 || Date.now() - savedAt < 3000;

// Creating the client already reads the stored session.
adoptFormerSession();

export const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false,
  },
  global: { fetch: watchedFetch },
});

export type Profile = {
  id: string;
  email: string;
  full_name: string;
  business_name: string;
  phone: string;
  role: "customer" | "manager" | "agent";
  // Optional: the column may not exist in the DB yet; missing/null means 0.
  discount_percent?: number | null;
  /** An AGENT's own ceiling — the largest discount they may grant. Set by the
   *  owner, pinned by the protect_privileged_profile_cols trigger so an agent
   *  cannot raise it themselves. Meaningless for customers and managers. */
  max_discount_percent?: number | null;
};
