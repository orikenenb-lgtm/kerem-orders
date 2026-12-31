// Products that ran out: moved to "ניגמרים" in Rivhit and off the site, and back. PURE: no network, no React, no DOM, so
// tests/finished.test.mjs runs this file as it is. What a screen says about every outcome stands here, in one place.
//
// The way of a move: finished_request() (supabase/2026-12-finished-products.sql) writes a request down, the edge function
// inventory-sync takes it to Rivhit and reads it back, and only then the product leaves the site.

import { editErrorHe, type RpcError } from "./inventory";

/** "ניגמרים" in Rivhit: its number, or its name in both spellings (the same rule as in the database). */
export const FINISHED_GROUP = 999;
export const isFinished = (p: { group_id?: number | null; category?: string | null }): boolean =>
  p.group_id === FINISHED_GROUP || /נ[י]?גמר/.test(p.category ?? "");

// ------------------------------------------------- the server's answers ---

export type Item = {
  id: string; name: string; sku: string; barcode: string; category: string;
  stock_quantity: number | null; picture_link: string | null; rotation_override: number | null;
};
/** In "ניגמרים" now. `by` = who asked for it here; null = it was done in Rivhit. `hidden` = brought back, it stays off the site: its old category is hidden there, or it is itself. */
export type MovedItem = Item & { moved_at: string | null; from_category: string; hidden: boolean; by: string | null };
export type RequestStatus = "pending" | "in_progress" | "done" | "failed" | "unknown" | "cancelled";
/** A move that is not over. `back` = out of "ניגמרים". */
export type OpenItem = Item & { request: string; status: RequestStatus; last_error: string | null; back: boolean; /** Rivhit did not answer: it goes on by itself, and the site shows it already. */ waits?: boolean };
export type Lists = { likely: Item[]; moved: MovedItem[]; open: OpenItem[] };

type Raw = Record<string, unknown>;
const isRaw = (v: unknown): v is Raw => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === "string" ? v : "");
const numOr = (v: unknown): number | null => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const STATUSES: readonly string[] = ["pending", "in_progress", "done", "failed", "unknown", "cancelled"];

/** null = there is nothing in it that could be moved. A product without a name is one all the same. */
export function toItem(v: unknown): Item | null {
  if (!isRaw(v) || !text(v.id)) return null;
  return {
    id: text(v.id), name: text(v.name).trim() || "מוצר בלי שם", sku: text(v.sku), barcode: text(v.barcode), category: text(v.category).trim(),
    stock_quantity: numOr(v.stock_quantity), picture_link: text(v.picture_link) || null, rotation_override: numOr(v.rotation_override),
  };
}

/** The answer of finished_products(). null = that is none: a screen must never say "nothing" when it does not know. */
export function parseLists(raw: unknown): Lists | null {
  if (!isRaw(raw)) return null;
  const { likely, moved, open } = raw;
  if (!Array.isArray(likely) || !Array.isArray(moved) || !Array.isArray(open)) return null;
  const all = <T>(rows: unknown[], one: (r: Raw) => T | null): T[] => rows.flatMap((r) => { const x = isRaw(r) ? one(r) : null; return x === null ? [] : [x]; });
  return {
    likely: all(likely, toItem),
    moved: all(moved, (r) => {
      const item = toItem(r);
      return item && { ...item, moved_at: text(r.moved_at) || null, from_category: text(r.from_category).trim(), hidden: r.hidden === true, by: text(r.by).trim() || null };
    }),
    // `id` is the request here; the product has its own place.
    open: all(open, (r) => {
      const item = toItem(r.product), request = text(r.id), status = text(r.status);
      return item && request && STATUSES.includes(status)
        ? { ...item, request, status: status as RequestStatus, last_error: text(r.last_error) || null, back: r.back === true, waits: r.waits === true }
        : null;
    }),
  };
}

/** A row of product_edit_requests, as the page reads it. */
export type RequestRow = {
  id: string; status: RequestStatus; last_error: string | null; waits?: boolean;
  old_group_id: number | null; new_group_id: number | null; old_category: string | null; new_category: string | null;
};
export function toRequest(v: unknown): RequestRow | null {
  if (!isRaw(v) || !text(v.id) || !STATUSES.includes(text(v.status))) return null;
  return {
    id: text(v.id), status: v.status as RequestStatus, last_error: text(v.last_error) || null, waits: !!text(v.retry_at),
    old_group_id: numOr(v.old_group_id), new_group_id: numOr(v.new_group_id), old_category: text(v.old_category).trim() || null, new_category: text(v.new_category).trim() || null,
  };
}
/** Which way does it go? "move" = into "ניגמרים". null = it changes something else (a name, a price). */
export const wayOf = (r: RequestRow): "move" | "back" | null =>
  r.new_group_id === null || r.new_group_id === r.old_group_id ? null : isFinished({ group_id: r.new_group_id, category: r.new_category }) ? "move" : "back";

/**
 * A newer answer of the server while he works in the lists. A row that he acted on (`acted`) stays where it is, with what
 * came of it: otherwise the next button slides under his finger. A product that is not over stands on top, and only there,
 * unless he looks at it further down already. `old` null = he has just come: everything as the server says.
 */
export function mergeLists(old: Lists | null, fresh: Lists, acted: (id: string) => boolean): Lists {
  const stay = <T extends Item>(was: readonly T[], now: readonly T[]): T[] => {
    const out = now.filter((r) => !acted(r.id) || !was.some((w) => w.id === r.id));
    was.forEach((row, i) => {
      if (!acted(row.id)) return;
      let at = 0; // right after the nearest row above it that is still there
      for (let k = i - 1; k >= 0 && !at; k--) at = out.findIndex((r) => r.id === was[k].id) + 1;
      out.splice(at, 0, row);
    });
    return out;
  };
  const below = (id: string) => !!old && acted(id) && [old.likely, old.moved].some((rows) => rows.some((r) => r.id === id));
  const open = stay(old?.open ?? [], fresh.open.filter((r) => !below(r.id)));
  const rest = <T extends Item>(rows: readonly T[]) => rows.filter((r) => !open.some((o) => o.id === r.id));
  return { open, likely: stay(old?.likely ?? [], rest(fresh.likely)), moved: stay(old?.moved ?? [], rest(fresh.moved)) };
}

// ------------------------------------------------------------- the words ---

/** The questions, with the name of the product between the two halves. `drop` = a move that is not over is given up. */
export type Question = "move" | "back" | "drop" | "drop-unknown";
export function askHe(q: Question, category?: string | null, hidden = false): { before: string; after: string; yes: string; no: string } {
  switch (q) {
    case "move": return { before: "להעביר את ״", after: "״ ל״ניגמרים״ ברווחית ולהוריד מהאתר?", yes: "כן, להעביר", no: "ביטול" };
    case "back": return { before: "להחזיר את ״", after: `״ ${category ? `ל״${category}״` : "לקטגוריה הקודמת שלו"} ברווחית${hidden ? "? באתר הוא יישאר מוסתר." : " ולהציג שוב באתר?"}`, yes: "כן, להחזיר", no: "ביטול" };
    case "drop": return { before: "לבטל את הבקשה? עוד לא השתנה כלום, ו״", after: "״ יישאר כמו שהוא.", yes: "כן, לבטל", no: "חזרה" };
    // Nothing is undone by that. The site copies Rivhit every 15 minutes, whatever is true there.
    case "drop-unknown": return { before: "לסגור בלי לבדוק? אם רווחית כבר קלטה את השינוי של ״", after: "״, האתר יתעדכן לבד תוך 15 דקות.", yes: "כן, לסגור", no: "חזרה" };
  }
}

/** What stands beside the button when a move is over, or cannot go on. */
export type Say = {
  tone: "ok" | "warn" | "bad";
  text: string;
  /** The button that helps. again = a new request. go = the same request goes on, or is looked up: nothing is ever written twice.
   *  anew = this one can never be finished: it is closed, and a new one is asked for. hide = the screen that hides a
   *  product on the site only. */
  help?: "again" | "go" | "anew" | "hide" | "count";
  label?: string;
};

const AGAIN = { help: "again", label: "נסו שוב" } as const;
const CHECK = { help: "go", label: "בדיקה חוזרת" } as const;
const NOTHING = "שום דבר לא השתנה.";
/** "ההעברה" and "ההחזרה": both are feminine, so one sentence fits the two. */
const deed = (back: boolean) => (back ? "ההחזרה" : "ההעברה");
const sentence = (s: string) => `${s.trim().replace(/\.+$/, "")}.`;

/** A request that is done, and has a word all the same: Rivhit has it, and the site does not show that. `bare`: not before
 *  the product has a name and a price there. `late`: with the next update (the row could not be written, or the price is another one now). */
export const doneBut = (lastError: string | null): { late?: boolean; bare?: boolean } =>
  !lastError ? {} : /אין לפריט שם או מחיר/.test(lastError) ? { bare: true } : { late: true };
/** `hidden`: it is back, and hidden on the site by hand. */
export function doneSay(back: boolean, category: string | null, o: { late?: boolean; bare?: boolean; hidden?: boolean } = {}): Say {
  if (!back) return { tone: "ok", text: o.late ? "✓ עבר ל״ניגמרים״ ברווחית. מהאתר הוא יורד תוך 15 דקות." : "✓ עבר ל״ניגמרים״ וירד מהאתר." };
  const to = category ? `ל״${category}״` : "לקטגוריה הקודמת";
  if (o.bare) return { tone: "warn", text: `✓ חזר ${to} ברווחית. לאתר הוא יחזור כשיהיו לו שם ומחיר ברווחית.` };
  if (o.hidden) return { tone: "warn", text: `✓ חזר ${to} ברווחית. באתר הוא עדיין מוסתר.`, help: "hide", label: "הסתרה מהאתר" };
  return { tone: "ok", text: o.late ? `✓ חזר ${to} ברווחית. לאתר הוא חוזר תוך 15 דקות.` : `✓ חזר ${to} וחזר לאתר.` };
}
export const SIMULATED: Say = { tone: "warn", text: "מצב סימולציה: שום דבר לא השתנה ברווחית או באתר." };
/** The database knew it before he pressed: his father was faster, in Rivhit. */
export const alreadySay = (back: boolean): Say => ({ tone: "ok", text: back ? "המוצר כבר לא ב״ניגמרים״." : "המוצר כבר ב״ניגמרים״ ולא מופיע באתר." });
/** Nobody knows what came of it: the line was cut, and the request cannot be read either. */
export const lostSay = (back: boolean): Say => ({ tone: "warn", text: `החיבור נקטע, ועוד לא ידוע אם ${deed(back)} נעשתה. הבדיקה החוזרת בטוחה: שום דבר לא נכתב פעמיים.`, ...CHECK });
/** The product has a request that goes the other way, or changes something else. */
export const otherSay = (way: "move" | "back" | null): Say =>
  way === null
    ? { tone: "bad", text: "יש למוצר הזה שינוי אחר שעוד לא הסתיים (שם, ברקוד או מחיר). קודם מסיימים אותו ב״עריכת פריט״ שבספירת המלאי, ואז לוחצים שוב.", help: "count", label: "לספירת המלאי" }
    : { tone: "warn", text: `יש למוצר הזה ${way === "back" ? "החזרה" : "העברה"} שעוד לא הסתיימה. אפשר להמשיך אותה, או לבטל אותה.`, help: "go", label: "להמשיך" };

/** finished_request() said no, or could not be asked. In every case nothing was written anywhere but a request at most. */
export function refusedSay(e: RpcError, back: boolean): Say {
  switch (e.kind) {
    case "network": return { tone: "bad", text: `אין חיבור. ${NOTHING}`, ...AGAIN };
    case "forbidden": return { tone: "bad", text: "רק מנהלים יכולים להעביר מוצרים." };
    case "missing_backend": return { tone: "bad", text: "ההעברה ל״ניגמרים״ עוד לא הופעלה בשרת." };
    case "not_found": return { tone: "bad", text: "המוצר לא נמצא. רעננו את הדף." };
    case "product_unavailable": return { tone: "bad", text: "המוצר לא מקושר לרווחית, ולכן אי אפשר להעביר אותו. אפשר להסתיר אותו מהאתר.", help: "hide", label: "הסתרה מהאתר" };
    case "other":
      if (/permission denied/.test(e.message)) return { tone: "bad", text: `ההעברות עצורות כרגע. ${NOTHING}` };
      if (e.message.includes("INV_NO_FORMER_GROUP")) return { tone: "bad", text: "לא ידוע מאיזו קטגוריה המוצר בא, ולכן מחזירים אותו ברווחית: מעבירים אותו שם לקטגוריה הנכונה, ותוך 15 דקות הוא חוזר לאתר." };
  }
  return { tone: "bad", text: `${deed(back)} לא יצאה לדרך. ${NOTHING}`, ...AGAIN };
}
/** The product is already where he wants it? The database answers that with a refusal of its own. */
export const isThere = (e: RpcError): boolean => e.kind === "other" && /INV_(ALREADY|NOT)_FINISHED\b/.test(e.message);

/** A request that is not done, by its status. `first` = it was found like that (a page that was loaded again), not tried just now. */
export function statusSay(status: RequestStatus, lastError: string | null, back: boolean, first = false, waits = false): Say {
  if (waits && (status === "pending" || status === "unknown")) return { tone: "ok", text: `${back ? "✓ חזר לאתר" : "✓ ירד מהאתר"}. רווחית לא עונה עכשיו, וזה ייכנס אליה לבד כשהיא תחזור.`, help: "go", label: "לבדוק עכשיו" };
  switch (status) {
    case "pending":
      return first ? { tone: "warn", text: `${deed(back)} נרשמה ועוד לא נעשתה.`, help: "go", label: "להמשיך" }
        : { tone: "bad", text: "רווחית לא ענתה, ושום דבר עוד לא השתנה.", help: "go", label: "נסו שוב" };
    case "in_progress": return { tone: "warn", text: `${deed(back)} עוד לא הסתיימה.`, ...CHECK };
    case "unknown":
      // Somebody changed something else of this product in Rivhit after the first try. Every further try ends like this one.
      if (/לא נשלח עדכון/.test(lastError ?? "")) return { tone: "warn", text: `המוצר השתנה ברווחית באמצע, ולכן ${deed(back)} נעצרה.`, help: "anew", label: "להתחיל מחדש" };
      return { tone: "warn", text: `לא ידוע אם רווחית קלטה את ${deed(back)}. הבדיקה החוזרת בטוחה: שום דבר לא נכתב פעמיים.`, ...CHECK };
    case "cancelled": return { tone: "warn", text: "הבקשה נסגרה במסך אחר.", ...AGAIN };
    default: {
      // Somebody moved it in Rivhit meanwhile. The site learns of it with the next update, and a new request before that says the same.
      if (/\((?:[^)]*\W)?(category|item_group_id)\b/.test(lastError ?? "")) {
        return { tone: "bad", text: `בינתיים המוצר עבר ברווחית לקטגוריה אחרת, ולכן ${NOTHING} אפשר לנסות שוב אחרי העדכון הבא של האתר, תוך 15 דקות.`, ...AGAIN };
      }
      // The answer was lost, and a second look did not find it there. Which of the two it was nobody knows, and only he knows whether it is still wanted.
      if (/לא נשלח שוב/.test(lastError ?? "")) return { tone: "warn", text: `${deed(back)} לא מופיעה ברווחית: היא לא הגיעה, או שמישהו ביטל אותה שם. היא לא נשלחה שוב.`, ...AGAIN };
      const why = editErrorHe(lastError);
      return { tone: "bad", text: `רווחית לא קיבלה את ${deed(back)}${/[א-ת]/.test(why) ? `: ${sentence(why)}` : "."} ${NOTHING}`, ...AGAIN };
    }
  }
}

/** The same with the name of the product, for whoever does not see its line any more, and where to go on with what is not over. */
export const aloud = (name: string, say: Say): string =>
  say.text.startsWith("✓ ") ? `✓ ״${name}״ ${say.text.slice(2)}` : `״${name}״: ${say.text}${say.help === "go" || say.help === "anew" ? " ממשיכים במסך ״מוצרים שנגמרו״." : ""}`;

let clock: Intl.DateTimeFormat | undefined;
/** "היום, 14:05", "אתמול, 09:30", "22.12, 16:10". In Israel time, wherever the phone is. */
export function whenHe(iso: string | null, now: Date = new Date()): string {
  const d = new Date(iso ?? NaN);
  if (Number.isNaN(d.getTime())) return "";
  clock ??= new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", day: "numeric", month: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const parts = (x: Date) => Object.fromEntries(clock!.formatToParts(x).map((p) => [p.type, p.value]));
  const a = parts(d), b = parts(now);
  const dayNo = (p: Record<string, string>) => Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day)) / 86_400_000;
  const ago = dayNo(b) - dayNo(a);
  return `${ago === 0 ? "היום" : ago === 1 ? "אתמול" : `${Number(a.day)}.${Number(a.month)}`}, ${a.hour}:${a.minute}`;
}
