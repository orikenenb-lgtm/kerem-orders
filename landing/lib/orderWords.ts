// "נדו ענבים שישים, שני קרטון סליים": what a manager says, dictates or pastes becomes the lines of an order. On this phone, without
// a server. docs/DECISIONS.md, D-050.
//
// One rule above all others: what is not certain is SAID. A line is `sure` only when exactly one product has every word he said, the
// thing itself among them ("פיל" alone is not "יויו פיל"), and one quantity belongs to it without doubt. Everything else is asked:
// a tap more is cheap, a wrong product in a parcel is not. tests/orderWords.test.mjs counts what is wrong without being said: 0.
//
// How: the text becomes words, numbers and breaks; numbers become quantities, unless the catalogue knows them as a part of a name
// ("ספיידרמן 3"); then every run of words gets the quantity beside it.

import { cartonInName, MAX_UNITS, type QuantityProduct } from "./quantity";
import { normalizeHe } from "./searchRank";

export type Said = QuantityProduct & { id: string; name: string; sku: string | null; barcode: string | null };
export type Per = "unit" | "dozen" | "pack" | "carton" | "box";
export type Amount = { n: number; per: Per };
export type SaidLine = {
  /** His own words, as they stand in the text. */
  said: string;
  /** How many he said. How many units that is depends on the product: unitsOf(). null = nothing certain was said. */
  amount: Amount | null;
  /** Units of the first option, before it is rounded to whole packs. null = he has to say it. */
  quantity: number | null;
  /** Best first. */
  options: { id: string; score: number }[];
  /** May go into the order as it stands. */
  sure: boolean;
  /** The product is certain, whatever is with the quantity. */
  one: boolean;
  /** Numbers that he may have meant as the quantity. */
  heard: number[];
  /** The same product stands in the list before this line. */
  twice?: boolean;
};
export type Understood = { lines: SaidLine[]; /** Words that are no product and no greeting. */ skipped: string[] };

// ------------------------------------------------------------- words ---

/** One word for the different ways a name is written or heard. Only names where the ear is no help: the rest is done by letters. */
const SAME = [
  "נדו נידו נאדו needoh nedo", "סטיצ סטיטש סטיצי stitch", "ספיידרמנ ספידרמנ spiderman", "סקוושי סקווישי סקוישי squishy", "פוקימונ פוקמונ פוקימונימ pokemon", "פאזל פזל puzzle",
  "לגו lego", "ברבי barbie", "סוניק sonic", "אלזה אלסה elsa", "באטמנ בטמנ batman", "סופרמנ superman", "פרוזנ frozen", "דיספלאי דיספליי דיספלי display", "בלוטוס בלוטות בלוטוט bluetooth", "לאבובו לבובו labubu",
  "קפיברה קפיבארה", "led לד", "3d תלתמימד", "usb יואסבי",
];
const CANON = new Map(SAME.flatMap((g) => { const [one, ...others] = g.split(" "); return others.map((o): [string, string] => [o, one]); }));
const plain = (s: string) => normalizeHe(s.replace(/\p{M}/gu, "")).replace(/ /g, "");
const canon = (w: string): string => CANON.get(w) ?? (w[0] === "ב" && CANON.has(w.slice(1)) ? CANON.get(w.slice(1))! : w);
const set = (s: string) => new Set(s.split(/[ |]+/).map(plain));

/** Said around an order and never a part of it. */
const NOISE = set("היי הי שלום אהלן הלו בוקר ערב צהריים טוב טובה מה נשמע שלומך שלומכם קורה צריך צריכה צריכים אני אנחנו רוצה רוצים תביא תביאי תביאו תשלח תשלחי תשלחו תרשום תרשמי תרשמו תכתוב תכתבי תוסיף תוסיפי תוסיפו שים תשים תשימי תן תני תנו אפשר בבקשה להזמין הזמנה ההזמנה להוסיף לשלוח לרשום את של לי לנו לו לה גם עוד אז אוקיי אוקי נו אהה אה אמ אממ זה זאת כזה תודה תודות רבה המון ל ב מ ה ש ו x פלוס כפול יש_לי ברכה בברכה להתראות ביי מהחנות החנות לחנות מדבר מדברת אבא אמא אחי אח כן זהו וזהו נא להשלים מלאי");
/** The same, unless a product has the word: "כוכב" may be a name, and a toy. */
const MAYBE_NOISE = set("אבי יוסי משה דוד דוידי יעקב אברהם יצחק שלמה מאיר אורי רון דני דנה דוד מיכל רחל שרה לאה רונית איציק מוטי שמעון חיים אלי עמית נועם דחוף בהקדם מחר היום מחרתיים שבת שבוע יום מבורך נעים חג שמח בשביל עבור ללקוח לקוח סניף בסדר עם או_קיי");
const GREETING = set("היי הי שלום אהלן הלו טוב");
const ASKS_FOR = set("צריך צריכה צריכים רוצה רוצים תביא תביאי תביאו תשלח תשלחי תשלחו תרשום תרשמי תרשמו תכתוב תוסיף אפשר מדבר מדברת ל");
/** With one of these the order may mean the opposite of what the words say. */
const DOUBT = set("לא בלי ללא חוץ במקום או אולי בערך לערך סליחה טעות רגע בעצם ביטול כמה האם יש אין מתי עולה עולים מחיר בשקל שקל שקלים שח ליד מכל סוג צבע הרבה");
/** The same, and what it is about comes after it. */
const TAKE_OUT = set("תוריד תורידי תורידו תוציא תוציאי תוציאו תמחק תמחקי תמחקו תבטל תבטלי תבטלו לבטל להוריד");
const NEW_ITEM = set("ועוד וגם בנוסף ובנוסף");
/** "גיל 3", "מספר 7": the number says which one. */
const NAMES_NUMBER = set("גיל מידה גודל מספר מס דגם");
const MEASURE = set('סמ ממ חלקים מל גרם ליטר מטר חלק');
/** The thing itself is the word after it. */
const HOLDER = set("בובת סט ערכת ערכה מארז שקית זוג משחק");

const UNITS = new Map<string, Per>([
  ...[..."יחידות יחידה יח יחי יחידת חתיכות חתיכה פריטים".split(" ")].map((w): [string, Per] => [plain(w), "unit"]),
  ...[..."קרטון קרטונים קרט ארגז ארגזים".split(" ")].map((w): [string, Per] => [plain(w), "carton"]),
  ...[..."תריסר תריסרים".split(" ")].map((w): [string, Per] => [plain(w), "dozen"]),
  ...[..."מארז מארזים דיספלאי מגש מגשים".split(" ")].map((w): [string, Per] => [plain(w), "pack"]),
  ...[..."חבילה חבילות שקית שקיות קופסה קופסאות קופסא בוקס".split(" ")].map((w): [string, Per] => [plain(w), "box"]),
]);
const ONES = new Map<string, number>(), TENS = new Map<string, number>();
["אחד אחת", "שניים שתיים שנים שתים שני שתי", "שלוש שלושה שלושת", "ארבע ארבעה ארבעת", "חמש חמישה חמשה חמשת", "שש שישה ששה ששת", "שבע שבעה שבעת", "שמונה שמונת", "תשע תשעה תשעת"].forEach((g, i) => set(g).forEach((w) => ONES.set(w, i + 1)));
["עשרים", "שלושים", "ארבעים", "חמישים חמשים", "שישים ששים", "שבעים", "שמונים", "תשעים"].forEach((g, i) => set(g).forEach((w) => TENS.set(w, (i + 2) * 10)));
const TEN = set("עשר עשרה עשרת"), HUNDRED = plain("מאה"), TWO_HUNDRED = set("מאתיים מאתים"), HUNDREDS = plain("מאות"), THOUSAND = plain("אלף"), TWO_THOUSAND = plain("אלפיים"), THOUSANDS = plain("אלפים");

/** "כדורים", "כדור", "כדורי" are one thing. At least three letters stay. */
function stem(w: string): string {
  let s = w;
  for (let i = 0; i < 2; i++) {
    const cut = s.length >= 6 && s.endsWith("יות") ? 3 : s.length >= 5 && /(ימ|ות)$/.test(s) ? 2 : s.length >= 4 && /[התי]$/.test(s) ? 1 : 0;
    if (!cut) break;
    s = s.slice(0, -cut);
  }
  return s;
}
/** The same sound, another letter. */
const SOUND: Record<string, string> = { "ט": "ת", "כ": "ק", "ע": "א" };
const sound = (w: string) => w.replace(/[טכע]/g, (c) => SOUND[c]).replace(/ה$/, "א");
/** The short one is the long one without a few of ו, י, א: "דינוזור". */
function fuller(a: string, b: string): boolean {
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  if (short.length < 5 || long.length - short.length > (short.length < 7 ? 1 : 2)) return false;
  let i = 0;
  for (const c of long) { if (c === short[i]) i++; else if (!"ויא".includes(c)) return false; }
  return i === short.length;
}
/** Changes from one word to the other, two neighbours that changed places counted as one. More than `most`: most + 1. */
function apart(a: string, b: string, most: number): number {
  if (Math.abs(a.length - b.length) > most) return most + 1;
  let before: number[] = [], row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const now = [i];
    let least = i;
    for (let j = 1; j <= b.length; j++) {
      let d = Math.min(row[j] + 1, now[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, before[j - 2] + 1);
      now.push(d);
      if (d < least) least = d;
    }
    if (least > most) return most + 1;
    before = row; row = now;
  }
  return row[b.length];
}

// ------------------------------------------------- the text in pieces ---

type Tok = { k: "word" | "num" | "code" | "pack" | "both" | "break" | "skip"; t: string; v: number; at: number; to: number; /** "20-30": both numbers. */ two?: number[] };
const PIECES: [Tok["k"] | "date" | "dot", RegExp][] = [
  ["skip", /https?:\/\/\S+/uy],
  ["skip", /(?:\+?972[\s-]?|0)(?:[57]\d|[2-489])[\s-]?\d{3}[\s-]?\d{4}(?!\d)/uy],
  ["skip", /\d{1,2}:\d{2}(?!\d)|\d+(?:\.\d+)?%/uy],
  ["skip", /\d{1,2}([./-])\d{1,2}\1(?:20)?\d{2}(?!\d)/uy],
  ["skip", /₪\s?\d+(?:\.\d+)?/uy],
  ["pack", /\d{1,3}\/\d{1,3}(?!\d)/uy],
  ["word", /\d+\s?[xX×*]\s?\d+(?!\d)/uy],
  ["both", /\d+[-–]\d+(?!\d)/uy],
  ["num", /\d{1,3}(?:,\d{3})+(?!\d)/uy],
  ["word", /[xX×*]\d+(?!\d)|\d+[xX×*](?!\p{L})/uy],
  ["word", /\d+(?:\.\d+)?[a-zA-Z]+\d*/uy],
  ["dot", /\d+\.\d+/uy],
  ["num", /\d+/uy],
  ["word", /[a-zA-Z][a-zA-Z\p{M}]*\d*/uy],
  ["word", /[\p{L}\p{M}]+(?:["'״׳`’][\p{L}\p{M}]+)*/uy],
  ["break", /\.(?=\s|$)|[\n,;|•●▪◦·+!?…]/uy],
];
/** What WhatsApp writes before every message it copies. */
const MESSAGE = /^\s*(?:\[[^\]\n]{6,40}\]\s*|\d{1,2}[./]\d{1,2}[./]\d{2,4}, \d{1,2}:\d{2} - )[^:\n]{1,40}:/gmu;

function cut(text: string, codes: ReadonlyMap<string, number[]>): Tok[] {
  let src = text.replace(MESSAGE, (m) => " ".repeat(m.length));
  // "1. ... 2. ..." counts the lines, not the toys. Only when it really counts, from 1.
  const starts = [...src.matchAll(/^[ \t]*(\d{1,2})(?:[.)](?=\s)|(?=[ \t]))/gmu)];
  const dotted = starts.every((m) => /[.)]$/.test(m[0]));
  if (starts.length && starts.every((m, i) => Number(m[1]) === i + 1) && (dotted || (starts.length > 1 && src.split("\n").filter((l) => l.trim()).every((l) => (l.match(/\d+/g) ?? []).length > 1)))) {
    src = src.replace(/^[ \t]*\d{1,2}(?:[.)](?=\s)|(?=[ \t]))/gmu, (m) => " ".repeat(m.length));
  }
  const out: Tok[] = [];
  let i = 0;
  scan: while (i < src.length) {
    const code = /[\p{L}\p{N}][\p{L}\p{N}-]*/uy; code.lastIndex = i;
    const c = code.exec(src)?.[0];
    if (c && /\d/.test(c) && (/^\d{7,}$/.test(c) && !/^0[57]\d{8}$/.test(c) || (/\D/.test(c) || c.length > 6) && codes.has(c.toLowerCase()))) { out.push({ k: "code", t: c.toLowerCase(), v: 0, at: i, to: i += c.length }); continue; }
    for (const [k, re] of PIECES) {
      re.lastIndex = i;
      const m = re.exec(src)?.[0];
      if (!m) continue;
      const tok: Tok = { k: k as Tok["k"], t: m, v: 0, at: i, to: i + m.length };
      if (k === "num") tok.v = Number(m.replace(/,/g, ""));
      else if (k === "both") tok.two = m.split(/[-–]/).map(Number);
      else if (k === "pack") { const [a, b] = m.split("/").map(Number); if (a === 1 && b > 1) tok.v = b; else tok.k = "skip"; }
      else if (k === "dot") { const [d, mo] = m.split(".").map(Number); tok.v = Number(m); tok.k = d <= 31 && mo >= 1 && mo <= 12 && !/^\s*(קרטון|תריסר|ארגז)/.test(src.slice(i + m.length)) ? "skip" : "num"; } // a day or a price
      else if (k === "word") {
        const by = m.match(/^(\d*)\s?[xX×*]\s?(\d*)$/);
        if (by && by[1] && by[2]) { tok.t = `${by[1]}x${by[2]}`; tok.two = [Number(by[1]) * Number(by[2]), Number(by[1]), Number(by[2])]; }
        else if (by && (by[1] || by[2])) { tok.k = "num"; tok.v = Number(by[1] || by[2]); }
        else tok.t = plain(m);
      }
      if (tok.k !== "word" || tok.t) out.push(tok);
      i += m.length;
      continue scan;
    }
    // "הזמנה:" at the end of a line is a heading.
    if (src[i] === ":" && /^:[ \t]*(\n|$)/.test(src.slice(i, i + 12))) out.push({ k: "break", t: ":", v: 0, at: i, to: i + 1 });
    i++;
  }
  return out;
}

/** The number that begins at `i`, in words or digits. `apartFrom`: "עשרים ארבע בשורה" is 20 and then "4 בשורה". */
function numberAt(ts: Tok[], i: number, known: (v: number, next: Tok | undefined) => boolean): { v: number; used: number; and: boolean; doubt?: number[] } | null {
  const first = ts[i];
  if (!first) return null;
  const w = (j: number) => (ts[j]?.k === "word" ? ts[j].t : "");
  const bare = (j: number) => (w(j)[0] === "ו" ? w(j).slice(1) : w(j));
  const digit = first.k === "num" ? first.v : 0;
  if (first.k === "num") {
    if (digit >= 1 && digit <= 10 && w(i + 1) === HUNDREDS) return { v: digit * 100, used: 2, and: false };
    if (digit >= 1 && digit <= 100 && (w(i + 1) === THOUSAND || w(i + 1) === THOUSANDS)) return { v: digit * 1000, used: 2, and: false };
    // "20 ושמונה סוניק": 28, or 20 and then 8?
    const more = digit >= 20 && digit < 1000 && digit % 10 === 0 && w(i + 1)[0] === "ו" ? ONES.get(bare(i + 1)) : undefined;
    if (more) return { v: digit + more, used: 2, and: false, doubt: [digit + more, digit, more] };
    return { v: digit, used: 1, and: false };
  }
  let v = 0, j = i, doubt: number[] | undefined;
  const and = w(i)[0] === "ו" && ![HUNDRED, THOUSAND].includes(w(i));
  const here = () => (j === i || w(j)[0] === "ו" ? bare(j) : w(j));
  const one = ONES.get(here());
  if (here() === THOUSAND) { v = 1000; j++; }
  else if (here() === TWO_THOUSAND) { v = 2000; j++; }
  else if (one && (w(j + 1) === THOUSANDS || w(j + 1) === THOUSAND)) { v = one * 1000; j += 2; }
  const h = ONES.get(here());
  if (here() === HUNDRED) { v += 100; j++; }
  else if (TWO_HUNDRED.has(here())) { v += 200; j++; }
  else if (h && h > 2 && w(j + 1) === HUNDREDS) { v += h * 100; j += 2; }
  /** Does the number at j begin a name of its own? With "ו" before it nobody can tell. */
  const own = (x: number, k: number): boolean => {
    if (!v || !known(x, ts[k])) return false;
    if (w(j)[0] === "ו") doubt = [v + x, v, x];
    return !doubt;
  };
  const t = TENS.get(here()), o = ONES.get(here());
  if (o && TEN.has(w(j + 1))) { if (!own(o + 10, j + 2)) { v += o + 10; j += 2; } }
  else if (t) { v += t; j++; const u = ONES.get(here()); if (u && !own(u, j + 1)) { v += u; j++; } }
  else if (o) { if (!own(o, j + 1)) { v += o; j++; } }
  else if (TEN.has(here())) { v += 10; j++; }
  return j > i ? { v, used: j - i, and, doubt } : null;
}

// ----------------------------------------------------- the catalogue ---

type Num = { v: number; before: string; after: string };
type Entry = { words: string[]; nums: Num[]; pack: number; carton: number; each: number[]; /** The name begins with its head. */ first: boolean };
type Hit = { good: ReadonlySet<number>; heads: ReadonlySet<number>; guess: ReadonlySet<number>; /** By its sound or a vowel letter only. */ soft: boolean };
type Fit = { all: ReadonlySet<number>; heads: ReadonlySet<number> };
export type WordIndex = {
  rows: readonly Said[]; byId: ReadonlyMap<string, Said>; entries: Entry[]; post: Map<string, Set<number>>; /** By the first word. */ heads: Map<string, Set<number>>; /** "ציפורניים" of "סט ציפורניים". */ held: Map<string, Set<number>>; joined: Map<string, Set<number>>; joinedHead: Map<string, Set<number>>;
  stems: Map<string, string[]>; bare: Map<string, string[]>; pairs: Set<string>; /** What names count: "4 צבעים", "3 גלגלים". */ counted: Set<string>; nums: Map<number, number[]>; codes: Map<string, number[]>; hits: Map<string, Hit>; fits: Map<string, Fit>; near: Map<string, [number, number][]>;
};
const NONE: ReadonlySet<number> = new Set();
const put = <K>(m: Map<K, Set<number>>, k: K, i: number) => { const s = m.get(k); if (s) s.add(i); else m.set(k, new Set([i])); };
const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => { const s = m.get(k); if (s) s.push(v); else m.set(k, [v]); };

/** Reads the names once. About 5 ms for 750 products; what a word means in them is remembered as he goes on. */
export function wordIndex(rows: readonly Said[]): WordIndex {
  const x: WordIndex = { rows, byId: new Map(rows.map((r) => [r.id, r])), entries: [], post: new Map(), heads: new Map(), held: new Map(), joined: new Map(), joinedHead: new Map(), stems: new Map(), bare: new Map(), pairs: new Set(), counted: new Set(), nums: new Map(), codes: new Map(), hits: new Map(), fits: new Map(), near: new Map() };
  rows.forEach((r, i) => {
    for (const c of new Set([r.sku, r.barcode])) if (c && c.trim().length > 2) push(x.codes, c.trim().toLowerCase(), i);
    const ts = threeInOne(cut(r.name.replace(/[-–*]/g, " "), new Map())).filter((t) => t.k !== "break" && t.k !== "skip");
    const e: Entry = { words: [], nums: [], pack: 0, carton: cartonInName(r.name) ?? 0, each: [], first: true };
    let last = "";
    for (let j = 0; j < ts.length; j++) {
      const t = ts[j];
      if (t.k === "pack") { e.pack = t.v; last = ""; continue; }
      if (t.k === "word" && UNITS.get(t.t) === "carton" && ts[j + 1]?.k === "num") { e.carton = ts[++j].v; if (ts[j + 1]?.t === "יח") j++; last = ""; continue; }
      if (t.t === "ק" && ts[j + 1]?.k === "num") { e.carton = ts[++j].v; if (ts[j + 1]?.t === "יח") j++; last = ""; continue; }
      if (t.k === "num" && ts[j + 1]?.t[0] === "י" && UNITS.get(ts[j + 1].t) === "unit") { e.each.push(t.v); j++; last = ""; continue; }
      const n = numberAt(ts, j, () => false);
      if (n) {
        const after = ts[j + n.used];
        if (after?.k === "word") x.counted.add(stem(canon(after.t)));
        e.nums.push({ v: n.v, before: last, after: after?.k === "word" ? canon(after.t) : "" });
        if (!e.words.length) e.first = false;
        j += n.used - 1; last = "";
        continue;
      }
      const w = canon(t.t);
      if (last) { x.pairs.add(`${last} ${w}`); const both = last + w; if (both.length >= 5) { put(x.joined, canon(both), i); if (e.words.length === 1) put(x.joinedHead, canon(both), i); } }
      e.words.push(w); last = w;
      // "שחמט 3" may be the beginning of "3 ב 1".
      const n1 = w.match(/^(\d+)[בx]\d+$/);
      if (n1) e.nums.push({ v: Number(n1[1]), before: "", after: "" });
      put(x.post, w, i);
    }
    if (e.words[0]) put(x.heads, e.words[0], i);
    if (HOLDER.has(e.words[0] ?? "") && e.words[1]) put(x.held, e.words[1], i);
    for (const n of new Set(e.nums.map((k) => k.v))) push(x.nums, n, i);
    x.entries.push(e);
  });
  for (const w of x.post.keys()) { push(x.stems, stem(w), w); if (/^[בוה]/.test(w) && w.length >= 4) push(x.bare, w.slice(1), w); }
  return x;
}

/** "3 ב 1" and "4 על 4" are words of a name. */
function threeInOne(ts: Tok[]): Tok[] {
  const out: Tok[] = [];
  for (let i = 0; i < ts.length; i++) {
    const a = numberAt(ts, i, () => false), mid = a && ts[i + a.used];
    const b = !a || mid?.k !== "word" ? null : mid.t === "ב" || mid.t === "על" ? numberAt(ts, i + a.used + 1, () => false) : mid.t === "באחד" ? { v: 1, used: 0 } : null;
    if (a && b && (mid!.t[0] === "ב" ? b.v === 1 && a.v < 100 : a.v === b.v && a.v < 10)) {
      const end = i + a.used + 1 + b.used;
      out.push({ k: "word", t: mid!.t[0] === "ב" ? `${a.v}ב1` : `${a.v}x${b.v}`, v: 0, at: ts[i].at, to: ts[end - 1].to });
      i = end - 1;
    } else out.push(ts[i]);
  }
  return out;
}

/** Which products have the word. `good`: it is this word, in another form or spelling at most. `guess`: it only looks like it. */
function look(x: WordIndex, word: string): Hit {
  const had = x.hits.get(word);
  if (had) return had;
  const good = new Set<number>(), heads = new Set<number>(), guess = new Set<number>();
  const take = (v: string) => { x.post.get(v)?.forEach((i) => good.add(i)); x.heads.get(v)?.forEach((i) => heads.add(i)); };
  const family = (w: string) => {
    x.stems.get(stem(w))?.forEach(take);
    x.bare.get(w)?.forEach(take);
    x.joined.get(w)?.forEach((i) => good.add(i)); x.joinedHead.get(w)?.forEach((i) => heads.add(i));
  };
  family(word); take(word);
  // Exactly so: one "מכונית" is not "סט מכוניות".
  x.held.get(word)?.forEach((i) => heads.add(i));
  // "הסוניק", "וגולות", "מהענבים"
  if (!good.size) for (const p of ["מה", "וה", "ול", "וב", "לה", "ה", "ו", "ל", "ב", "מ"]) if (word.startsWith(p) && word.length - p.length >= (p === "מ" ? 4 : 3)) { family(canon(word.slice(p.length))); if (good.size) break; }
  let soft = false;
  if (!good.size) for (const v of x.post.keys()) if (fuller(word, v) || (word.length >= 4 && word.length === v.length && sound(word) === sound(v))) { take(v); soft = true; }
  if (!good.size && word.length >= 3) {
    const w = /^[והלב]/.test(word) && word.length >= 5 ? word.slice(1) : word;
    for (const [v, ids] of x.post) {
      const n = Math.min(word.length, v.length);
      if (n >= 3 && (v.startsWith(word) || (n >= 4 && word.startsWith(v)) || (n >= 4 && (apart(word, v, n >= 7 ? 2 : 1) <= (n >= 7 ? 2 : 1) || apart(w, v, 1) <= 1)) || (n === 3 && word.length + v.length > 6 && apart(word, v, 1) <= 1))) ids.forEach((i) => guess.add(i));
    }
  }
  const hit = { good, heads, guess, soft };
  x.hits.set(word, hit);
  return hit;
}

// ----------------------------------------------------- runs of words ---

type Word = { t: string; num?: number; at: number; to: number };
type Thing = { words: Word[]; pack: number; carton: number; each: number; codes: string[]; at: number; to: number; doubt: boolean; /** "וענבים" */ and: boolean };
type Many = { amount: Amount | null; heard: number[]; doubt: boolean; /** Or it belongs to the name. */ which?: boolean; all: boolean; and: boolean; at: number; to: number };
type Item = { thing: Thing; many: Many | null; unsure: boolean; heard: number[] };

const meet = (a: ReadonlySet<number> | null, b: ReadonlySet<number>): Set<number> => { const out = new Set<number>(); for (const i of a ?? b) if (b.has(i)) out.add(i); return out; };
/** The products that have every word. Two words that are written as one ("סופר מן") count as that one. `heads`: he began with the
 *  thing itself. That and a word that is written as in the name are needed to be sure. */
function fits(x: WordIndex, words: readonly Word[]): Fit {
  // He types on: all the other lines are the same as a letter ago.
  const key = words.map((w) => w.t).join(" "), had = x.fits.get(key);
  if (had) return had;
  let all: Set<number> | null = null, heads: ReadonlySet<number> | null = null, soft = true;
  const said = new Set<string>();
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w.num !== undefined) { all = meet(all, new Set(x.nums.get(w.num) ?? [])); continue; }
    let h = look(x, w.t);
    const next = words[i + 1];
    if (next && next.num === undefined && (!h.good.size || !look(x, next.t).good.size)) {
      const both = canon(w.t + next.t), j = x.post.has(both) || x.joined.has(both) ? look(x, both) : null;
      if (j) { h = j; i++; }
    }
    // The same word again: another thing has begun.
    if (said.has(w.t)) h = { ...h, good: new Set([...h.good].filter((k) => x.entries[k].words.filter((v) => v === w.t).length > 1)) };
    said.add(w.t);
    all = meet(all, h.good);
    heads ??= h.heads;
    soft &&= h.soft;
  }
  const fit: Fit = { all: all ?? NONE, heads: soft || !heads ? NONE : heads };
  if (x.fits.size > 4000) x.fits.clear();
  x.fits.set(key, fit);
  return fit;
}

const isThing = (e: Thing | Many | undefined): e is Thing => !!e && "words" in e;
const newThing = (at: number): Thing => ({ words: [], pack: 0, carton: 0, each: 0, codes: [], at, to: at, doubt: false, and: false });

/** One stretch of text without a break: things and quantities, in their order. */
function elements(x: WordIndex, ts: Tok[], begin: number, end: number): (Thing | Many)[] {
  const list: (Thing | Many)[] = [];
  /** `carry`: a word of doubt stood before anything else. */
  let cur: Thing | null = null, greeted = false, carry = false;
  const open = (t: Tok): Thing => { if (!cur) { cur = newThing(t.at); cur.doubt = carry; carry = false; list.push(cur); } cur.to = t.to; return cur; };
  const known = (v: number, next: Tok | undefined): boolean => {
    if (next?.k !== "word") return false;
    const n = canon(next.t);
    return (x.nums.get(v) ?? []).some((i) => x.entries[i].nums.some((k) => k.v === v && k.after && (k.after === n || stem(k.after) === stem(n))));
  };
  const inside = ts.slice(0, end);
  const number = (i: number) => (i < end ? numberAt(inside, i, known) : null);
  /** A quantity begins here, and not a number of a name. */
  const quantityAt = (i: number): boolean => { const n = number(i); return !!n && !known(n.v, inside[i + n.used]) || (i < end && (ts[i].k === "both" || (ts[i].k === "word" && ["carton", "dozen"].includes(UNITS.get(ts[i].t) ?? "")))); };
  const many = (amount: Amount | null, heard: number[], unsure: boolean, from: number, to: number, and: boolean): number => {
    let all = false;
    // "24 מכל אחד"
    if (to < end && ["מכל", "כל", "לכל"].map(plain).includes(ts[to].t) && ts[to + 1]?.t === plain("אחד")) { all = true; to += 2; }
    cur = null;
    list.push({ amount: unsure ? null : amount, heard: unsure ? heard : amount ? [amount.n] : [], doubt: unsure, all, and, at: ts[from].at, to: ts[to - 1].to });
    return to - 1;
  };
  for (let i = begin; i < end; i++) {
    const t = ts[i];
    if (t.k === "skip") continue;
    if (t.k === "code") { open(t).codes.push(t.t); continue; }
    if (t.k === "both") { i = many(null, t.two!, true, i, i + 1, false); continue; }
    const word = t.k === "word" ? canon(t.t) : "";
    if (t.k === "pack") {
      if (t.v === 2 && ["carton", "dozen"].includes(UNITS.get(ts[i + 1]?.t ?? "") ?? "") && i + 1 < end) { i = many({ n: 0.5, per: UNITS.get(ts[i + 1].t)! }, [], false, i, i + 2, false); continue; }
      const th = cur ?? [...list].reverse().find(isThing) ?? open(t);
      th.pack = t.v; th.to = Math.max(th.to, t.to);
      continue;
    }
    if (word && t.two) { if (x.post.has(word)) open(t).words.push({ t: word, at: t.at, to: t.to }); else i = many(null, t.two, true, i, i + 1, false); continue; }
    const unit = UNITS.get(t.t), next = inside[i + 1];
    // "ק 288", "קרטון 300": how it is packed, copied from its name. "קרטון אחד" is one carton.
    if ((unit === "carton" || t.t === "ק") && number(i + 1) && !["carton", "dozen"].includes(UNITS.get(inside[i + 1 + number(i + 1)!.used]?.t ?? "") ?? "")) {
      const n = number(i + 1)!;
      if (n.v === 1) { i = many({ n: 1, per: "carton" }, [], false, i, i + 1 + n.used, false); continue; }
      const th = cur ?? open(t);
      th.carton = n.v; i += n.used; if (inside[i + 1]?.t === "יח") i++; th.to = ts[i].to;
      continue;
    }
    if ((unit === "carton" || unit === "dozen") && !(next?.k === "word" && x.pairs.has(`${word} ${canon(next.t)}`))) {
      const half = next?.t === plain("וחצי");
      i = many({ n: half ? 1.5 : 1, per: unit }, [], false, i, i + (half ? 2 : 1), false);
      continue;
    }
    const part = t.t === plain("חצי") ? 0.5 : t.t === plain("רבע") ? 0.25 : 0;
    const n = part ? null : number(i);
    if (part || n) {
      let to = i + (n?.used ?? 1), v = n?.v ?? part;
      const half = !!n && inside[to]?.t === plain("וחצי") ? 1 : 0;
      const per = UNITS.get(inside[to + half]?.t ?? "") ?? (inside[to + half]?.t === "ק" ? "carton" : undefined);
      const after = inside[to];
      if (part && per !== "carton" && per !== "dozen") { open(t).words.push({ t: word, at: t.at, to: t.to }); continue; }
      if (n && !half) {
        const before = cur as Thing | null, mine = before && before.words.length ? fits(x, before.words).all : null;
        const named = known(v, after);
        // "גיל 3", "30 ס״מ", "ספיידרמן 3 24"
        let name = (before && NAMES_NUMBER.has(before.words.at(-1)?.t ?? "")) || (after?.k === "word" && MEASURE.has(after.t));
        // A thing of its own begins with the next word: "6 מכוניות שלט" is six of them, though somebody sells "משאית מובילית 6 מכוניות".
        const other = after?.k === "word" && x.counted.has(stem(canon(after.t)));
        const own = (named || other) && [...(x.heads.get(canon(after!.t)) ?? NONE), ...(x.stems.get(stem(canon(after!.t))) ?? []).flatMap((s) => [...(x.heads.get(s) ?? NONE)])].some((k) => x.entries[k].first);
        const has = !!mine && [...mine].some((k) => x.entries[k].nums.some((q) => q.v === v));
        if ((named && has) || ((named || other) && !own)) name = true;
        const goesOn = quantityAt(to) || (!isThing(list[0]) && to >= end);
        if (!name && has && goesOn && !per && number(to)?.v !== 1) name = true; // "שחמט 3 1" is half of "3 ב 1"
        if (name) { const th = open(t); th.words.push({ t: String(v), num: v, at: t.at, to: ts[to - 1].to }); th.to = ts[to - 1].to; i = to - 1; continue; }
        const lit = per === "unit" && after?.t === "יח" && !!mine && [...mine].some((k) => x.entries[k].each.includes(v));
        if (lit && quantityAt(to + 1)) { before!.each = v; before!.to = after!.to; i = to; continue; }
        // "סט חול 8": eight of them, or the one with 8 parts?
        const which = (has || named) && !per;
        if (lit || which) { i = many(null, [v], true, i, lit ? to + 1 : to, n.and); (list[list.length - 1] as Many).which = true; continue; }
      }
      const spoken = per && !(["box", "pack", "carton"].includes(per) && after && inside[to + 1]?.k === "word" && x.pairs.has(`${canon(after.t)} ${canon(inside[to + 1].t)}`));
      if (half) v += 0.5;
      // "שניים וחצי" of nothing.
      if (half && !spoken) { i = many(null, [], true, i, to + 1, n!.and); continue; }
      if (spoken) to += half + 1;
      if (spoken && inside[to]?.t === plain("וחצי")) { v += 0.5; to++; }
      const money = !spoken && ["שקל", "שקלים", "שח"].map(plain).includes(inside[to]?.t ?? "");
      if (money) { i = to; continue; }
      // "24 ב 12": the second one is a price.
      if (!spoken && t.k === "num" && ts[i - 1]?.t === "ב" && i > begin) { const q = list[list.length - 1]; if (!q || isThing(q)) i = many(null, [v], true, i, to, false); else i = to - 1; continue; }
      const bad = !!n?.doubt || (!spoken && !Number.isInteger(v)) || v <= 0;
      i = many({ n: v, per: spoken ? per! : "unit" }, bad ? (n?.doubt ?? []).filter((q) => q > 0) : [], bad, i, to, !!n?.and);
      continue;
    }
    const out = TAKE_OUT.has(t.t.replace(/^ו/, ""));
    if (out) cur = null;
    if ((out || DOUBT.has(t.t)) && !x.post.has(word)) { const q = list[list.length - 1]; if (q) q.doubt = true; if (!cur) carry = true; continue; }
    const hit = look(x, word);
    if (NOISE.has(t.t) || (MAYBE_NOISE.has(t.t) && !hit.good.size)) { greeted ||= GREETING.has(t.t); continue; }
    // "היי רונלדו צריך": whoever is greeted has a name.
    if (greeted && !cur && !list.length && !hit.good.size) { greeted = false; if (next && !ASKS_FOR.has(next.t)) carry = true; continue; }
    greeted = false;
    const th = open(t);
    if (!th.words.length) th.and = t.t[0] === "ו" && !x.post.has(word);
    th.words.push({ t: word, at: t.at, to: t.to });
  }
  return list;
}

/** Every thing gets the quantity beside it. A text that begins with a thing says the quantity after it, one that begins with a
 *  number before it. `live`: he is still speaking, so what is missing at the end is only not said yet. */
function pair(x: WordIndex, list: (Thing | Many)[], live: boolean): Item[] {
  // "קורקינט 3 גלגלים 24", "ענבים 24 מהכחולים 12": a word that nobody knows after the number may belong to the thing before it.
  list.forEach((e, k) => { if (k > 0 && isThing(e) && e.words[0]?.num === undefined && e.words[0] && !look(x, e.words[0].t).good.size) { list[k - 1].doubt = true; if (k > 1) list[k - 2].doubt = true; } });
  const items: Item[] = [];
  /** The number after it or the one before it: both are offered. */
  const nobodyKnows = () => {
    for (const i of items) {
      const k = list.indexOf(i.thing), beside = [list[k + 1], list[k - 1]].flatMap((e) => (!e || isThing(e) ? [] : e.heard));
      i.unsure = true; i.heard = [...new Set(beside)];
    }
  };
  let held: Many | null = null, mixed = false;
  if (isThing(list[0])) {
    list.forEach((e, k) => {
      if (isThing(e)) { items.push({ thing: e, many: held, unsure: !!held, heard: held?.heard ?? [] }); held = null; return; }
      const last = items[items.length - 1];
      if (!last.many) { last.many = e; return; }
      last.unsure = true; last.thing.to = Math.max(last.thing.to, e.to); last.heard = [...last.heard, ...last.many.heard, ...e.heard];
      if (isThing(list[k + 1]) && (list[k + 2] === undefined || isThing(list[k + 2]))) held = e;
    });
    const last = items[items.length - 1], many = list.filter((e) => !isThing(e)).length;
    // "ענבים 60 סוניק 24 רמיקוב": is the last number missing, or was the first one not heard? One of the two would move every
    // quantity to its neighbour. Only "24 ורמיקוב" is clear by itself.
    if ((!last.many || last.many.which) && many && !live && !last.thing.and) nobodyKnows();
    return items;
  }
  for (const e of list) {
    if (!isThing(e)) { if (held) mixed = true; held = e; continue; }
    items.push({ thing: e, many: held, unsure: false, heard: held?.heard ?? [] });
    held = null;
  }
  if (mixed || (held && !live)) nobodyKnows();
  return items;
}

// ------------------------------------------------------------ lines ---

/** How many units that is of this product. null = the number of a pack or of a carton is not known, or it comes out uneven. */
export function unitsOf(a: Amount, p: Said): number | null {
  const pack = Math.floor(Number(p.display_qty) || 0), carton = Math.floor(Number(p.carton_qty) || 0);
  const one = a.per === "unit" ? 1 : a.per === "dozen" ? 12 : a.per === "carton" ? (carton >= 2 ? carton : cartonInName(p.name)) : a.per === "pack" && pack > 1 && p.sell_by !== "unit" ? pack : null;
  const n = one === null ? NaN : a.n * one;
  return Number.isInteger(n) && n > 0 && n <= MAX_UNITS ? n : null;
}

const SHOWN = 8;
/** What has a part of the words, or words that look like them: 0..1, the rare words count more. */
function near(x: WordIndex, words: readonly Word[]): [number, number][] {
  const key = words.map((w) => w.t).join(" "), had = x.near.get(key);
  if (had) return had;
  const total = x.entries.length, score = new Map<number, number>();
  let sum = 0;
  for (const w of words) {
    const h = w.num === undefined ? look(x, w.t) : { good: new Set(x.nums.get(w.num) ?? []), guess: NONE as ReadonlySet<number> };
    const weight = Math.log(1 + total / Math.max(1, h.good.size || h.guess.size));
    sum += weight;
    h.good.forEach((i) => score.set(i, (score.get(i) ?? 0) + weight));
    h.guess.forEach((i) => { if (!h.good.has(i)) score.set(i, (score.get(i) ?? 0) + weight * 0.7); });
  }
  const got = [...score].map(([i, s]): [number, number] => [i, Math.round((s / sum) * 100) / 100]).filter(([, s]) => s >= 0.34);
  if (x.near.size > 4000) x.near.clear();
  x.near.set(key, got);
  return got;
}
function rank(x: WordIndex, th: Thing, fit: ReadonlySet<number>, bought: (id: string) => boolean): SaidLine["options"] {
  const score: [number, number][] = fit.size ? [...fit].map((i) => [i, 1]) : near(x, th.words);
  // What this customer bought before is first among equals, then what begins with his word, then the name with the fewest words that he did not say.
  const heads = fits(x, th.words).heads;
  const key = (i: number) => (bought(x.rows[i].id) ? 1000 : 0) + (heads.has(i) ? 100 : 0) - x.entries[i].words.length;
  return [...score].sort((a, b) => b[1] - a[1] || key(b[0]) - key(a[0]) || a[0] - b[0]).slice(0, SHOWN).map(([i, s]) => ({ id: x.rows[i].id, score: s }));
}

/** Several things without a number between them: the fewest pieces that are all in the catalogue. null = it is one thing. */
function apartFromEachOther(x: WordIndex, words: Word[]): Word[][] | null {
  if (words.length < 2 || words.length > 24 || words.some((w) => w.num === undefined && !look(x, w.t).good.size && !look(x, w.t).guess.size)) return null;
  const best: (Word[][] | null)[] = [[]];
  for (let to = 1; to <= words.length; to++) {
    best[to] = null;
    for (let from = 0; from < to; from++) {
      const before = best[from];
      if (!before || (best[to] && before.length + 1 >= best[to]!.length)) continue;
      const piece = words.slice(from, to), f = fits(x, piece);
      if ([...f.all].some((i) => f.heads.has(i))) best[to] = [...before, piece];
    }
  }
  const got = best[words.length];
  return got && got.length > 1 ? got : null;
}

function lineOf(x: WordIndex, text: string, item: Item, bought: (id: string) => boolean, split: boolean): SaidLine {
  const th = item.thing, m = item.many;
  let fit: ReadonlySet<number>, heads: ReadonlySet<number>;
  const f = fits(x, th.words);
  if (th.codes.length) {
    fit = th.codes.map((c): ReadonlySet<number> => new Set(x.codes.get(c) ?? [])).reduce((a, b) => meet(a, b));
    if (th.words.length) fit = meet(fit, f.all);
    heads = fit;
  } else {
    fit = new Set([...f.all].filter((i) => { const e = x.entries[i]; return (!th.pack || e.pack === th.pack) && (!th.carton || e.carton === th.carton) && (!th.each || e.each.includes(th.each)); }));
    // The whole name was copied: then the longer name that has all of it is not meant.
    if (fit.size > 1 && (th.pack || th.carton || th.each)) {
      const whole = [...fit].filter((i) => x.entries[i].words.length === th.words.filter((w) => w.num === undefined).length);
      if (whole.length === 1) fit = new Set(whole);
    }
    heads = f.heads;
  }
  const options = rank(x, th, fit, bought), one = !split && fit.size === 1 && heads.has([...fit][0]);
  const doubt = item.unsure || th.doubt || !!m?.doubt, amount = doubt ? null : m?.amount ?? null;
  const p = options.length ? x.byId.get(options[0].id)! : null;
  const quantity = amount && p ? unitsOf(amount, p) : null;
  const heard = new Set(doubt ? (item.heard.length ? item.heard : m?.heard ?? []) : []);
  if (amount && quantity === null) { heard.add(amount.n); for (const by of [Number(p?.display_qty), p ? cartonInName(p.name) : 0]) if (by && by > 1) heard.add(amount.n * by); }
  const at = Math.min(th.at, m?.at ?? th.at), to = Math.max(th.to, m?.to ?? th.to);
  return { said: text.slice(at, to).replace(/\s+/g, " ").trim(), amount, quantity, options, one, sure: one && quantity !== null, heard: [...heard].filter((h) => Number.isInteger(h) && h > 0 && h <= MAX_UNITS).slice(0, 3) };
}

/** The whole text, as lines of an order. `live`: he is still speaking. */
export function understand(text: string, x: WordIndex, { bought = () => false, live = false }: { bought?: (id: string) => boolean; live?: boolean } = {}): Understood {
  const ts = threeInOne(cut(text, x.codes)), parts: { list: (Thing | Many)[]; title: boolean }[] = [];
  for (let from = 0, i = 0; i <= ts.length; i++) {
    const t = ts[i];
    if (t && t.k !== "break" && !(t.k === "word" && NEW_ITEM.has(t.t))) continue;
    const list = elements(x, ts, from, i);
    if (t?.t === "?") for (const e of list) e.doubt = true;
    // "ענבים 24 ו־36 אננס": with "and" before the number another line begins.
    let start = 0;
    for (let k = 1; k <= list.length; k++) {
      const e = list[k];
      if (k < list.length && (isThing(e) || !e.and || !isThing(list[k + 1]))) continue;
      if (k > start) parts.push({ list: list.slice(start, k), title: k === list.length && t?.t === ":" });
      start = k;
    }
    from = i + 1;
  }
  const items: Item[] = [], skipped: string[] = [];
  const skip = (th: Thing) => { const s = text.slice(th.at, th.to).replace(/\s+/g, " ").trim(); if (s) skipped.push(s); };
  for (let i = 0; i < parts.length; i++) {
    const alone = (k: number) => parts[k]?.list.length === 1;
    if (!alone(i)) { items.push(...pair(x, parts[i].list, live && i === parts.length - 1)); continue; }
    if (parts[i].title && isThing(parts[i].list[0]) && !(alone(i + 1) && !isThing(parts[i + 1].list[0]))) { skip(parts[i].list[0] as Thing); continue; }
    // A name on one line and its number on the next.
    const run: (Thing | Many)[] = [];
    let k = i;
    while (alone(k) && !(k > i && parts[k].title)) run.push(parts[k++].list[0]);
    i = k - 1;
    if (run.every(isThing)) { items.push(...run.map((thing) => ({ thing, many: null, unsure: false, heard: [] }))); continue; }
    if (!isThing(run[0]) && (items.length || !run.some(isThing))) {
      // A number that belongs to nobody. It may correct the line before it.
      const last = items[items.length - 1];
      if (last) { last.unsure = true; last.heard = [...(last.many?.heard ?? []), ...(run[0] as Many).heard]; } else skipped.push(text.slice(run[0].at, run[0].to).trim());
      if (!run.some(isThing)) continue;
    }
    items.push(...pair(x, run, live && i === parts.length - 1));
  }
  // "24 מכל אחד" is for everything before it that has no number yet.
  items.forEach((it, i) => { if (it.many?.all) for (let k = i - 1; k >= 0 && !items[k].many; k--) items[k].many = { ...it.many, at: items[k].thing.at, to: items[k].thing.to }; });

  const lines: SaidLine[] = [];
  for (const it of items) {
    const th = it.thing, line = lineOf(x, text, it, bought, false);
    const pieces = !th.codes.length && !fits(x, th.words).all.size ? apartFromEachOther(x, th.words) : null;
    if (pieces) {
      const first = !!it.many && it.many.at < th.at;
      pieces.forEach((words, k) => {
        const thing: Thing = { ...newThing(words[0].at), words, to: words[words.length - 1].to, doubt: th.doubt };
        const his = it.many && (it.many.all || k === (first ? 0 : pieces.length - 1)) ? it.many : null;
        lines.push(lineOf(x, text, { thing, many: his && his.all ? { ...his, at: thing.at, to: thing.to } : his, unsure: it.unsure, heard: it.heard }, bought, true));
      });
    } else if (!it.many && !it.heard.length && (line.options[0]?.score ?? 0) < 0.5) skip(th);
    else lines.push(line);
  }
  const seen = new Set<string>();
  for (const l of lines) {
    if (!l.one) continue;
    const { id } = l.options[0];
    if (seen.has(id)) { l.twice = true; l.sure = false; }
    seen.add(id);
  }
  return { lines, skipped };
}

/** He speaks and pauses: is the line whole? "נדו ענבים שישים" is, "נדו" and "שישים נדו" are not: what comes next belongs to it. */
export function finished(line: string): boolean {
  const ts = cut(line, new Map()).filter((t) => t.k !== "word" || !NOISE.has(t.t));
  const never = () => false, end = ts.length - (UNITS.has(ts[ts.length - 1]?.t ?? "") ? 1 : 0);
  if (ts.length < 2 || numberAt(ts, 0, never)) return false;
  if (end < ts.length && ["carton", "dozen"].includes(UNITS.get(ts[end].t)!)) return true;
  for (let i = Math.max(1, end - 6); i < end; i++) { const n = numberAt(ts, i, never); if (n && i + n.used === end) return true; }
  return false;
}
