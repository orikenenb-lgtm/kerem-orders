// Phone sign-in. Accounts opened through "לקוח קיים" (supabase/functions/
// rivhit-express) have no real email — most Rivhit customers have none — so
// each one signs in through a fixed, never-deliverable address made from the
// phone. Typing the phone on the login form is just this mapping.
//
// KEEP IN STEP with supabase/functions/rivhit-express/lib.ts (canonPhone,
// loginEmailForPhone): tests/rivhitExpress.test.mjs checks the two agree.

export const LOGIN_EMAIL_DOMAIN = "phone.kerem-toys.invalid";

/** 050-123-4567 / 0501234567 / +972 50 123 4567 → "501234567"; "" if not a phone. */
export function canonPhone(raw: unknown): string {
  let d = String(raw ?? "").replace(/\D/g, "");
  if (d.startsWith("972")) d = d.slice(3);
  d = d.replace(/^0+/, "");
  return d.length === 8 || d.length === 9 ? d : "";
}

export function loginEmailForPhone(raw: unknown): string {
  const c = canonPhone(raw);
  return c ? `t${c}@${LOGIN_EMAIL_DOMAIN}` : "";
}

/** What he means, without what a copied text or a keyboard adds to it: invisible
 *  direction marks, spaces at the ends, and the digits of an Arabic keyboard. And
 *  00972 is +972: canonPhone, here and in the function, knows only the second. */
export const cleanInput = (raw: string): string => raw
  .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "")
  .replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) & 15))
  .trim()
  .replace(/^00(?=[\s-]*972[^@]*$)/, "+");

/** What the login form sends to Supabase: an email as typed (lowercased), or
 *  the phone account's address when the field holds a phone and no "@". */
export function loginIdentifier(raw: string): string {
  const s = cleanInput(raw);
  if (s.includes("@")) return s.toLowerCase();
  return loginEmailForPhone(s) || s.toLowerCase();
}

/** True for a phone account's internal address — never shown to anyone. */
export function isPhoneLoginEmail(email: string | null | undefined): boolean {
  return !!email && email.toLowerCase().endsWith(`@${LOGIN_EMAIL_DOMAIN}`);
}

/** The other way round: what he types to sign in. His email, or the phone of a phone account. */
export function signInName(email: string | null | undefined): string {
  // An account of a personal link (supabase/functions/customer-link) has nothing that he could type.
  if (email && isPhoneLoginEmail(email) && !/^t\d/i.test(email)) return "";
  return email && isPhoneLoginEmail(email) ? `0${email.slice(1, email.indexOf("@"))}` : (email ?? "");
}
