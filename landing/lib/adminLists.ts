// Small rules of the manager's list screens (prices, price lists, hiding, photos): how a product is found,
// what a typed price means, and when a price looks like a slip. No React, no network: tests/adminLists.test.mjs.

import { normalizeHe, sanitizeQuery } from "./searchRank";
import { num } from "./ui";

/** "מוצר אחד", and from two on "1,234 מוצרים". */
export const countHe = (n: number, one: string, many: string): string => (n === 1 ? one : `${num(n)} ${many}`);

/**
 * What a product must have to be found: one ILIKE pattern for every word he typed, in any order. Searched as one piece of
 * text, a product was not found by its own name: Rivhit writes two spaces in every tenth name, and the screen shows one.
 * In place of the quotation marks of a phone (Rivhit has only ' and ") stands "_", which is any one character.
 */
export const searchPatterns = (typed: string): string[] =>
  sanitizeQuery(typed).split(" ").filter(Boolean).map((w) => `%${w.replace(/[`´‘’“”׳״\\]/g, "_")}%`);
/** One such pattern as a filter for .or(): in the name, the code or the barcode. Several .or() are joined by AND. */
export const inNameOrCode = (pattern: string): string => ["name", "sku", "barcode"].map((c) => `${c}.ilike.${pattern}`).join(",");
/** The same question to a list that is on the phone already. Nothing typed = everything. */
export function hasWords(text: string, typed: string): boolean {
  const t = normalizeHe(text);
  return normalizeHe(typed).split(" ").every((w) => t.includes(w));
}

/**
 * The price field while he types. A comma is a decimal point (Hebrew and Arabic keyboards have it beside the digits):
 * dropped, it made 1250 of "12,50" before his eyes. Only before three digits ("1,250", "1,234.50": pasted from a table,
 * since a typed comma is a point at once) it parts the thousands.
 */
export const priceAsTyped = (typed: string): string =>
  (/(^|[^\d.,])[1-9]\d{0,2}(,\d{3})+(?!\d)/.test(typed) ? typed.replace(/,/g, "") : typed)
    .replace(/[\u066B\u060C,]/g, ".")
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[^\d.]/g, "")
    .replace(/^(\d*\.\d*).*$/, "$1");

/** A tenth of the usual price, or less: nearly always a digit is missing (3 instead of 30), or the point is in the wrong place. */
export const tooLow = (price: number, usual: number): boolean => price > 0 && usual > 0 && Math.round(price * 100) <= Math.round(usual * 10);
