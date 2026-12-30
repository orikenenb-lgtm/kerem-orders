// Staff access levels (supabase/2026-11-staff-access.sql) — PURE helpers.
//
// Nothing here touches the network, React or the DOM, so
// tests/staffAccess.test.mjs can transpile this file and assert on it. The
// server is the real guard (every inv_* RPC, RLS on the stock-count tables,
// team_list / set_staff_level / inv_item_cost); the UI only mirrors it.

export const STAFF_LEVELS = ["owner", "manager_full", "manager", "count_approve", "count_only", "viewer"] as const;
export type StaffLevel = (typeof STAFF_LEVELS)[number];
/** What set_staff_level accepts: a level, or 'none' (remove all staff access). */
export type StaffChoice = StaffLevel | "none";

export type StaffAccess = {
  level: StaffLevel | null;
  view: boolean;
  count: boolean;
  approve: boolean;
  report: boolean;
  manage: boolean;
  cost: boolean;
  owner: boolean;
};

export const LEVEL_HE: Record<StaffChoice, string> = {
  owner: "בעלים",
  manager_full: "מנהל מלא",
  manager: "מנהל רגיל",
  count_approve: "ספירה + אישור",
  count_only: "ספירת מלאי בלבד",
  viewer: "צפייה בלבד",
  none: "ללא הרשאה",
};

/** One line per level, shown on the team page. */
export const LEVEL_DESC: Record<StaffChoice, string> = {
  owner: "הכול, כולל מחיר עלות וניהול ההרשאות של כל הצוות.",
  manager_full: "הכול באתר ובספירת המלאי, כולל מחיר עלות. בלי ניהול הרשאות.",
  manager: "הכול באתר ובספירת המלאי, בלי מחיר עלות ובלי ניהול הרשאות.",
  count_approve: "סריקה, ספירה ואישור שליחת הספירה לרווחית. בלי מחירים ובלי שאר מסכי הניהול.",
  count_only: "סריקה וספירה בלבד. בלי אישור, בלי מחירים ובלי ייצוא.",
  viewer: "רואה ספירות, היסטוריה וייצוא לאקסל. לא משנה כלום.",
  none: "לקוח רגיל (או סוכן) — בלי גישה לספירת המלאי.",
};

export const levelLabel = (level: string | null | undefined): string =>
  level && level in LEVEL_HE ? LEVEL_HE[level as StaffChoice] : LEVEL_HE.none;

/** Capabilities per level — the same table as inv_can() / can_see_cost(). */
export function capabilitiesFor(level: StaffLevel | null): StaffAccess | null {
  if (!level) return null;
  const mgr = level === "owner" || level === "manager_full" || level === "manager";
  return {
    level,
    view: true,
    count: level !== "viewer",
    approve: mgr || level === "count_approve",
    report: level !== "count_only",
    manage: mgr,
    cost: level === "owner" || level === "manager_full",
    owner: level === "owner",
  };
}

const isLevel = (v: unknown): v is StaffLevel => typeof v === "string" && (STAFF_LEVELS as readonly string[]).includes(v);

/**
 * my_staff_access() answer → StaffAccess. Anything unusable (error, missing
 * function, wrong shape) falls back: a manager is a plain 'manager' (no cost,
 * not an owner), everyone else has no staff access.
 */
export function parseStaffAccess(raw: unknown, isManager: boolean): StaffAccess | null {
  const fallback = isManager ? capabilitiesFor("manager") : null;
  const o = Array.isArray(raw) ? raw[0] : raw;
  if (!o || typeof o !== "object") return fallback;
  const r = o as Record<string, unknown>;
  if (typeof r.view !== "boolean") return fallback;
  const level = isLevel(r.level) ? r.level : null;
  if (!level && !r.view) return null;
  const b = (k: string) => r[k] === true;
  return { level, view: b("view"), count: b("count"), approve: b("approve"), report: b("report"), manage: b("manage"), cost: b("cost"), owner: b("owner") };
}

/** Price quotes have levels of their own (quote_access, supabase/2026-12-quotes.sql). */
export type QuotesLevel = "worker" | "approver";
export const quotesLevelText = (l: QuotesLevel): string => `הצעות מחיר: ${l === "approver" ? "מאשר" : "עובד"}`;

/** A change that needs an explicit "are you sure?" on the team page. */
const MANAGER_TIERS = ["owner", "manager_full", "manager"];
export function needsConfirm(from: string | null | undefined, to: StaffChoice): boolean {
  if (MANAGER_TIERS.includes(to)) return true;
  if (to === "none") return !!from;
  // Taking a manager tier away also removes access to every admin screen.
  return !!from && MANAGER_TIERS.includes(from);
}

/** `quotes`: his price-quote level. The server removes it together with the staff level, and with the manager role. */
export function confirmText(name: string, from: string | null | undefined, to: StaffChoice, quotes: QuotesLevel | null = null): string {
  const who = name || "המשתמש";
  if (to === "none") return `להסיר את כל ההרשאות של ${who} (${[levelLabel(from), quotes && quotesLevelText(quotes)].filter(Boolean).join(", ")})?`;
  if (from && MANAGER_TIERS.includes(from) && !MANAGER_TIERS.includes(to)) {
    return `להוריד את ${who} מ${levelLabel(from)} ל${LEVEL_HE[to]}? הגישה לכל מסכי הניהול באתר תוסר${quotes ? ", וגם הגישה להצעות המחיר" : ""}.`;
  }
  if (to === "owner") return `לתת ל${who} הרשאת בעלים? בעלים רואים מחיר עלות ויכולים לשנות הרשאות של כולם.`;
  return `לתת ל${who} הרשאת ${LEVEL_HE[to]}? זו גישה לכל מסכי הניהול באתר.`;
}

/** Hebrew text for an error from team_list / set_staff_level. */
export function staffErrorText(message: string | null | undefined): string {
  const m = String(message ?? "");
  if (m.includes("STAFF_LAST_OWNER")) return "אי אפשר להסיר את הבעלים האחרון.";
  if (m.includes("לבעלים בלבד") || m.includes("QUOTE_FORBIDDEN")) return "רק בעלים יכולים לשנות הרשאות.";
  if (m.includes("INV_BAD_INPUT")) return "רמת ההרשאה לא תקינה.";
  if (m.includes("INV_NOT_FOUND")) return "המשתמש לא נמצא.";
  if (/fetch|network|Failed/i.test(m)) return "אין חיבור לשרת. נסו שוב.";
  if (/^[א-ת]/.test(m)) return m; // a rule of the database, in its own words
  return "השמירה נכשלה. נסו שוב.";
}

/** "₪12.50" — the cost price as shown on the item card. */
export function formatCost(n: number | null | undefined): string | null {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return null;
  return `₪${Number(n).toFixed(2)}`;
}
