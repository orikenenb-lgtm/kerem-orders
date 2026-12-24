// What the price-quote screens keep on this phone and the server does not have
// yet: picking marks on their way, and corrections that were not sent.
//
// Small and without imports on purpose: the site header asks here before a
// logout, on every page of the site, and must not pull in lib/quotes.ts.

export const QUEUE_PREFIX = "kt_quote_marks_v1";
export const DRAFT_PREFIX = "kt_quote_draft_v1";

export type DeviceMarks = { user: string; name: string | null; number: number; waiting: number };
export type DeviceDraft = {
  user: string; id: string; kind: "correction" | "new"; number: number | null; customer: string | null;
  /** The version the server confirmed. 0 = it has nothing of it. */
  version: number;
  /** There are changes here that the server does not have. */
  dirty: boolean;
};
type Reader = Pick<Storage, "getItem" | "key" | "length">;

/** Every stored value under `prefix:<user>:<rest>`, of every user of this phone. */
function read<T>(storage: Reader | null, prefix: string, make: (user: string, rest: string, value: Record<string, unknown>) => T | null): T[] {
  const out: T[] = [];
  try {
    for (let i = 0; storage && i < storage.length; i++) {
      const k = storage.key(i);
      const m = k?.startsWith(`${prefix}:`) ? k.slice(prefix.length + 1).match(/^([^:]+):(.+)$/) : null;
      if (!k || !m) continue;
      try {
        const v = JSON.parse(storage.getItem(k) ?? "null") as Record<string, unknown> | null;
        const x = v && typeof v === "object" ? make(m[1], m[2], v) : null;
        if (x) out.push(x);
      } catch { /* damaged: nothing to tell */ }
    }
  } catch { /* storage blocked */ }
  return out;
}

export function marksOnDevice(storage: Reader | null): DeviceMarks[] {
  return read(storage, QUEUE_PREFIX, (user, rest, v): DeviceMarks | null => {
    const waiting = Array.isArray(v.entries) ? v.entries.length : 0;
    return waiting && /^\d+$/.test(rest) ? { user, name: typeof v.who === "string" && v.who ? v.who : null, number: Number(rest), waiting } : null;
  }).sort((a, b) => b.number - a.number);
}

export function draftsOnDevice(storage: Reader | null): DeviceDraft[] {
  return read(storage, DRAFT_PREFIX, (user, _rest, v): DeviceDraft | null => {
    if (v.v !== 1 || typeof v.id !== "string" || (v.kind !== "correction" && v.kind !== "new") || !Array.isArray(v.lines)) return null;
    const customer = (v.customer as { name?: unknown } | null)?.name;
    return {
      user, id: v.id, kind: v.kind, number: typeof v.number === "number" ? v.number : null, customer: typeof customer === "string" && customer ? customer : null,
      version: Number(v.version) || 0, dirty: v.dirty !== false,
    };
  });
}

/** What to ask before this user signs out, or null. His work stays on this
 *  phone and goes on only when HE signs in here again. */
export function logoutQuestion(storage: Reader | null, userId: string): string | null {
  const marks = marksOnDevice(storage).filter((m) => m.user === userId).reduce((n, m) => n + m.waiting, 0);
  const drafts = draftsOnDevice(storage).filter((d) => d.user === userId && d.dirty).length;
  if (!marks && !drafts) return null;
  const what = [
    marks > 0 && (marks === 1 ? "סימון אחד שעוד לא נשלח" : `${marks} סימונים שעוד לא נשלחו`),
    drafts > 0 && (drafts === 1 ? "תיקון אחד שלא שלחתם" : `${drafts} תיקונים שלא שלחתם`),
  ].filter(Boolean).join(" ו-").replace(/ ו-(?=[א-ת])/g, " ו"); // "ו-2 תיקונים" but "ותיקון אחד"
  return `במכשיר הזה יש ${what}. אם תתנתקו עכשיו, זה יחכה עד שתתחברו שוב במכשיר הזה. להתנתק בכל זאת?`;
}
