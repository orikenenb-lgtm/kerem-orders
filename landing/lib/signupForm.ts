// The rules of the registration form (app/components/auth/RegisterForm.tsx):
// which phone and which ח״פ are good, and when there really is an account.
// Pure, so that tests/signupForm.test.mjs can hold them to it.

import { inputErrorHe } from "./authErrors";
import { cleanInput } from "./phoneLogin";

export const digits = (raw: string): string => cleanInput(raw).replace(/\D/g, "");

/**
 * The phone as the shop dials it ("0501234567", "046321234"), or "" when it cannot
 * be one. A right number must never be refused: Chrome fills in "+972501234567" by
 * itself, others write dots or brackets, a shop may have only a landline or a 1-700
 * number, and a number from abroad begins with a +. A missing digit is refused.
 */
export function phoneToKeep(raw: string): string {
  const all = digits(raw);
  // After 972 there is no 0; some write it anyway.
  const home = all.replace(/^(00)?9720?(?=\d{8,9}$)/, "0");
  if (/^(0[57]\d{8}|0[23489]\d{7}|1[578]\d{8})$/.test(home)) return home;
  const abroad = /^\D*\+/.test(raw) || all.startsWith("00") ? all.replace(/^00/, "") : "";
  return /^(?!0|972)\d{8,15}$/.test(abroad) ? `+${abroad}` : "";
}

/**
 * ח״פ, עוסק מורשה or ת״ז: 9 digits. Fewer only when what is missing are zeros at the
 * front (an old ת״ז): then the check digit fits, the rule of isIsraeliIdValid in
 * supabase/functions/rivhit-express/lib.ts. It is not asked of 9 digits: 10 of the
 * 351 numbers in Rivhit fail it.
 */
export function isVatNumber(raw: string): boolean {
  const d = digits(raw);
  if (d.length === 9) return true;
  if (d.length < 5 || d.length > 9 || !Number(d)) return false;
  const sum = [...d.padStart(9, "0")].reduce((s, c, i) => {
    const x = Number(c) * (1 + (i % 2));
    return s + (x > 9 ? x - 9 : x);
  }, 0);
  return sum % 10 === 0;
}

export const SIGNUP_FAILED = "פתיחת החשבון נכשלה. נסו שוב בעוד רגע.";

/**
 * The answer of the signup function: "" = there is an account, else what he reads,
 * and there is none. ONLY { ok: true } is an account. When the function is down or
 * missing the platform answers by itself ({ code: "BOOT_ERROR", message }), and that
 * once looked like a success. What the sign-in service says in English is passed on
 * by the function as it is; he reads Hebrew.
 */
export function signupRefusal(answer: unknown): string {
  const a = (answer && typeof answer === "object" ? answer : {}) as { ok?: unknown; error?: unknown; message?: unknown };
  if (a.ok === true && a.error === undefined) return "";
  for (const said of [a.error, a.message]) {
    if (typeof said !== "string") continue;
    const he = /[א-ת]/.test(said) ? said : inputErrorHe(said);
    if (he) return he;
  }
  return SIGNUP_FAILED;
}
