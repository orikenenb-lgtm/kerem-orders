// What the management screens share about people: finding one, a percent as it was typed, a count and a server's
// answer in words. Pure: tests/adminPeople.test.mjs runs this file.

import { canonPhone } from "../../../lib/phoneLogin";
import { normalizeHe } from "../../../lib/searchRank";
import { num } from "../../../lib/ui";

type Text = string | number | null | undefined;

/** The marks that come along when a number is copied from a chat or from the contacts. Nobody sees them. */
const UNSEEN = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
/** Typed as a phone number, or as a part of one, and as nothing else. */
const isNumber = (typed: string) => /^[\d\s()+.\-–־/]+$/.test(typed.replace(UNSEEN, ""));
const digits = (s: Text): string => String(s ?? "").replace(/\D/g, "");
/** Is this whole phone in the field? Some fields hold two of them. (04-8123456 is not in 054-8123456.) */
const hasPhone = (field: Text, phone: string) => canonPhone(field) === phone || ["0", "972"].some((before) => digits(field).includes(before + phone));

/**
 * Finds a person by what was typed. Every word has to appear somewhere, in any order, so "אבי תל אביב" finds the shop
 * although the words come from three fields. `numbers` = his phone and his ח״פ: a part of them is found however the
 * dashes stand, there and here, and a whole phone also as +972. null = nothing was typed.
 */
export function finder(typed: string): ((texts: Text[], numbers: Text[]) => boolean) | null {
  const words = normalizeHe(typed).split(" ").filter(Boolean);
  if (!words.length) return null;
  const phone = isNumber(typed) ? canonPhone(typed) : "";
  return (texts, numbers) => {
    if (phone && numbers.some((n) => hasPhone(n, phone))) return true;
    const all = normalizeHe([...texts, ...numbers, ...numbers.map(digits)].filter(Boolean).join(" "));
    return words.every((w) => all.includes(w));
  };
}

/**
 * The Rivhit cards for what was typed: all the words are in the name. By phone only when a phone was typed: the digit
 * of "סניף 2" stands in nearly every phone, and one tap on a stranger's card gives the account his prices.
 */
export function cardsFor<C extends { name: string; phone: string | null }>(cards: C[], typed: string): C[] {
  const words = normalizeHe(typed).split(" ").filter(Boolean);
  if (!words.length) return [];
  const part = isNumber(typed) ? digits(typed) : "";
  const phone = part ? canonPhone(typed) : "";
  return cards.filter((c) => {
    const name = normalizeHe(c.name);
    if (words.every((w) => name.includes(w))) return true;
    return part !== "" && (digits(c.phone).includes(part) || (phone !== "" && hasPhone(c.phone, phone)));
  });
}

/**
 * A percent as it was typed: "15", "7,5", "15%". null = this is no number from 0 to `max`, so there is nothing to save.
 * Never made into another number: 150 was saved as 99, "-15" as 15 and "7,5" as 75 (the same rule as D-014 in docs/DECISIONS.md).
 * "1 5" is none either: it may be 15 or 1.5.
 */
export function percentOf(typed: string, max: number): number | null {
  const s = typed.replace(UNSEEN, "").replace(/^[\s%]+|[\s%]+$/g, "").replace(",", ".");
  if (!/^(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const n = Number(s);
  return n <= max ? n : null;
}

/** Half the price and more is asked about once more, much as in the customers' catalogues (D-014): it is mostly a slip.
 *  50 too: that is what a 5 makes when it comes to stand before the old 0. */
export const sureOfDiscount = (percent: number, name: string): boolean =>
  percent < 50 || window.confirm(`לתת ל״${name}״ ${percent}% הנחה על כל המחירים?`);

/** "הזמנה אחת", "2 הזמנות", "1,204 הזמנות". */
export const howMany = (n: number, one: string, many: string): string => (n === 1 ? one : `${num(n)} ${many}`);

/**
 * The Hebrew sentence in what a server said, without the code around it: Rivhit's own words come as
 * "Document.New error_code -24: הפריט אינו קיים". `other` when there is no Hebrew in it.
 */
export function inHebrew(said: unknown, other = ""): string {
  const s = String(said ?? "").trim();
  const at = s.search(/[א-ת]/);
  if (at < 0) return other;
  return /[a-z{<]/i.test(s.slice(0, at)) ? s.slice(at).split(/"\s*[,}]|[{}<>]| — (?=[a-z])/i)[0].trim() : s;
}
