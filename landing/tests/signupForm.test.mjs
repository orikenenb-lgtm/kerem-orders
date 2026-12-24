// The rules of the registration form (lib/signupForm.ts): a right phone is never
// refused, a missing digit is, and only { ok: true } counts as an account. The last
// part asks the real signup function what it answers (same harness as captchaKey).
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { loadTs } from "./parity/load-ts.mjs";

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log("✓", name); };
const { digits, isVatNumber, phoneToKeep, SIGNUP_FAILED, signupRefusal } = await loadTs("signupForm");
const { canonPhone } = await loadTs("phoneLogin");
const root = new URL("../../supabase/functions/", import.meta.url);

await t("a phone is accepted however it is written, and kept in one form", () => {
  const same = {
    "0501234567": ["0501234567", "050-1234567", "050-123 4567", "050.123.4567", "(050) 123-4567", " 050 1234567 ", "050–1234567", "+972501234567", "+972 50-123-4567", "972501234567", "00972501234567", "+972-050-1234567", "+972 (0)50 1234567", "\u202a+972 50-123-4567\u202c", "\u200f050-1234567", "٠٥٠١٢٣٤٥٦٧", "050-1234567 דנה"],
    "046321234": ["046321234", "04-6321234", "04-632-1234", "+972 4-632-1234", "97246321234", "+972 (0)4 6321234"],
    "035551234": ["03-5551234"], "025551234": ["02-555-1234"], "085551234": ["08-5551234"],
    // A number that begins with 09-72 is not the code of the country.
    "097212345": ["09-7212345", "+972 9-721-2345"], "0721234567": ["072-1234567"], "0771234567": ["077-1234567"], "0599123456": ["0599123456"],
    "1700123456": ["1-700-123-456"], "1800123456": ["1800-123-456"], "1599123456": ["1-599-123456"],
    "+970599123456": ["+970 59-912-3456", "00970599123456", "+970599123456"], "+12125551234": ["+1 (212) 555-1234"],
  };
  for (const [want, ways] of Object.entries(same)) for (const way of ways) assert.equal(phoneToKeep(way), want, way);
});

await t("what cannot be a phone is refused: a digit too few or too many, no code, a ח״פ, words", () => {
  for (const s of ["", " ", "050-123-456", "050-123-45678", "+972 50-123-456", "+972501234567890", "04-632123", "04-63212345", "5551234", "501234567", "514123456", "06-1234567", "0123456789", "אין", "*2700", "106", "050-1234567 / 052-7654321", "+", "+972", "+050"]) assert.equal(phoneToKeep(s), "", s);
});

await t("every phone of the quick entry that is whole is a phone here too, and says the same", () => {
  for (const s of ["050-123-4567", "+972 50 123 4567", "04-812-3456", "972-4-8123456", "077-1234567"]) assert.equal(canonPhone(phoneToKeep(s)), canonPhone(s), s);
});

await t("ח״פ / עוסק מורשה: 9 digits, or fewer when only zeros are missing in front", async () => {
  for (const s of ["514123456", "51-412345-6", "51 412345 6", "012345674", "12345674", "000000018", "123456789", "\u200f514123456"]) assert.ok(isVatNumber(s), s);
  for (const s of ["", "אין", "0", "00000", "123", "51412345", "1234567", "5141234567", "050-1234567", "abc"]) assert.ok(!isVatNumber(s), s);
  assert.equal(digits("ח״פ 51-412345-6"), "514123456");
  // Under 9 digits the same rule as the quick entry.
  const code = readFileSync(new URL("rivhit-express/lib.ts", root), "utf8");
  const X = await loadTs("express", {}, "", (await import("../node_modules/typescript/lib/typescript.js")).default.transpileModule(code, { compilerOptions: { module: 99, target: 9 } }).outputText);
  for (let i = 12_345_000; i < 12_346_000; i++) assert.equal(isVatNumber(String(i)), X.isIsraeliIdValid(String(i)), String(i));
});

await t("ONLY { ok: true } is an account", () => {
  assert.equal(signupRefusal({ ok: true, role: "customer" }), "");
  // The platform answers by itself when the function is down, overloaded or missing.
  for (const a of [{ code: "BOOT_ERROR", message: "Function failed to start (please check logs)" }, { code: "WORKER_LIMIT", message: "Function failed due to not having enough compute resources (please check logs)" }, { code: "NOT_FOUND", message: "Requested function was not found" }, { code: 401, message: "Invalid JWT" },
    {}, null, undefined, "", "ok", "<html>Welcome to the WiFi</html>", [], [{ ok: true }], 200, true, { ok: "true" }, { ok: 1 }, { ok: false }, { role: "customer" }, { error: "" }, { ok: true, error: "x" }]) assert.equal(signupRefusal(a), SIGNUP_FAILED, JSON.stringify(a));
});

await t("the reason of the server is passed on in Hebrew, never in English", () => {
  for (const error of ["האימייל הזה כבר רשום — אפשר להתחבר ישירות.", "כתובת האימייל אינה תקינה", "אימות האבטחה נכשל, נסו שוב."]) assert.equal(signupRefusal({ error }), error);
  assert.equal(signupRefusal({ ok: false, message: "יותר מדי ניסיונות, נסו שוב מאוחר יותר." }), "יותר מדי ניסיונות, נסו שוב מאוחר יותר.");
  assert.equal(signupRefusal({ error: "Password is known to be weak and easy to guess, please choose a different one." }), "הסיסמה הזאת קלה מדי לניחוש. בחרו סיסמה אחרת.");
  assert.equal(signupRefusal({ error: "Password should be at least 8 characters." }), "הסיסמה קצרה מדי — צריך לפחות 8 תווים.");
  for (const error of ["Database error creating new user", "Unexpected end of JSON input", "duplicate key value violates unique constraint \"profiles_pkey\"", "method not allowed"]) assert.equal(signupRefusal({ error }), SIGNUP_FAILED, error);
});

await t("the signup function says ok: true in one place only, at its very end, and error everywhere else", () => {
  const code = readFileSync(new URL("signup/index.ts", root), "utf8").replace(/\/\/.*$/gm, "");
  const answers = [...code.matchAll(/return json\((\{[^}]*\})/g)].map((m) => m[1]);
  assert.ok(answers.length >= 8, "the answers were found");
  assert.deepEqual(answers.filter((a) => /ok:/.test(a)), ["{ ok: true, role }"]);
  for (const a of answers) assert.match(a, /ok: true|error:/, a);
});

console.log(`\n${n} registration form tests passed`);
