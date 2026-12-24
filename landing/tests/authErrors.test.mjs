// lib/authErrors.ts: the English of the sign-in service in words that say what to do.
import { strict as assert } from "node:assert";
import { loadTs } from "./parity/load-ts.mjs";

let n = 0;
const t = (name, fn) => { fn(); n++; console.log("✓", name); };
const { authErrorHe, inputErrorHe } = await loadTs("authErrors");
const LINK = "הקישור אינו תקף או שפג תוקפו. בקשו קישור חדש.", NET = "שגיאת רשת. בדקו את החיבור ונסו שוב.", OTHER = "אירעה שגיאה. נסו שוב מאוחר יותר.";

t("a slip in the address is a slip in the address, not an old link", () => {
  for (const m of ["Unable to validate email address: invalid format", 'Email address "dana@" is invalid']) assert.equal(authErrorHe(m), "כתובת האימייל אינה תקינה. בדקו אותה ונסו שוב.", m);
});
t("a password the server refuses: choose another one, waiting does not help", () => {
  assert.equal(authErrorHe("New password should be different from the old password."), "זו הסיסמה הקודמת שלכם. בחרו סיסמה אחרת.");
  for (const m of ["Password is known to be weak and easy to guess, please choose a different one.", "Password should contain at least one character of each: abcdefghijklmnopqrstuvwxyz, 0123456789."]) assert.equal(authErrorHe(m), "הסיסמה הזאת קלה מדי לניחוש. בחרו סיסמה אחרת.", m);
  assert.equal(authErrorHe("Password should be at least 6 characters."), "הסיסמה קצרה מדי — צריך לפחות 6 תווים.");
  assert.equal(authErrorHe("Password cannot be longer than 72 characters"), "הסיסמה ארוכה מדי — אפשר עד 72 תווים.");
});
t("an old link, a used one, and a sign-in that ended meanwhile", () => {
  for (const m of ["Email link is invalid or has expired", "Token has expired or is invalid", "invalid claim: missing sub claim", "Auth session missing!", "Session from session_id claim in JWT does not exist"]) assert.equal(authErrorHe(m), LINK, m);
});
t("the page of a filter or of some WiFi answered in our place: no word of a link to one who signs in", () => {
  // As Chrome, an old Chrome, Safari and Firefox say it, and an empty answer.
  for (const m of [`Unexpected token '<', "<!doctype "... is not valid JSON`, "Unexpected token < in JSON at position 0", "JSON Parse error: Unrecognized token '<'", "JSON.parse: unexpected character at line 1 column 1 of the JSON data", "Unexpected end of JSON input"]) assert.equal(authErrorHe(m), NET, m);
});
t("no network, as every browser says it", () => {
  for (const m of ["Failed to fetch", "NetworkError when attempting to fetch resource.", "Load failed", "fetch failed"]) assert.equal(authErrorHe(m), NET, m);
});
t("the ones from before", () => {
  assert.equal(authErrorHe("Invalid login credentials"), "אימייל או סיסמה שגויים. נסו שוב.");
  assert.equal(authErrorHe("Email not confirmed"), "החשבון עדיין לא אומת. בדקו את תיבת המייל שלכם.");
  for (const m of ["For security purposes, you can only request this after 43 seconds.", "email rate limit exceeded", "Request rate limit reached"]) assert.equal(authErrorHe(m), "יותר מדי ניסיונות. המתינו רגע ונסו שוב.", m);
  assert.equal(authErrorHe("Email logins are disabled"), "התחברות עם אימייל אינה זמינה כרגע. פנו אלינו בטלפון.");
});
t("never English, whatever comes", () => {
  for (const m of ["Database error creating new user", "User is banned", "{}", "", null, undefined, "Error sending recovery email"]) assert.doesNotMatch(authErrorHe(m), /[a-z]/i, String(m));
  assert.equal(authErrorHe("Internal Server Error"), OTHER);
  // Nothing wrong with what he typed: then this one says nothing, and the form says that it failed.
  for (const m of ["Database error creating new user", "Email address \"a@b.co\" cannot be used as it is not authorized", "Invalid login credentials", "", null]) assert.equal(inputErrorHe(m), "", String(m));
});
console.log(`\n${n} auth error tests passed`);
