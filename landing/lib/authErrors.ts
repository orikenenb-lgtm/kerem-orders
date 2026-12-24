// Map Supabase Auth error messages (English, server-supplied) to Hebrew.
//
// The auth screens previously interpolated the raw `err.message` into a Hebrew
// sentence ("ההתחברות נכשלה: Invalid login credentials"), which reads as broken,
// unprofessional copy at the highest-friction moments (sign-in / recovery).
// This translates the handful of messages Supabase actually returns and falls
// back to a clean generic Hebrew line for anything unrecognized — never English.

/** Something is wrong with the password or the address itself, so another one
 *  helps and waiting does not. "" = it is something else. */
export function inputErrorHe(raw: string | undefined | null): string {
  const m = (raw || "").toLowerCase();
  if (/different from the old/.test(m)) return "זו הסיסמה הקודמת שלכם. בחרו סיסמה אחרת.";
  const size = m.match(/password.*(at least|longer than) (\d+) char/);
  if (size) {
    return size[1] === "at least"
      ? `הסיסמה קצרה מדי — צריך לפחות ${size[2]} תווים.`
      : `הסיסמה ארוכה מדי — אפשר עד ${size[2]} תווים.`;
  }
  if (/password.*(weak|easy to guess|should contain)/.test(m)) return "הסיסמה הזאת קלה מדי לניחוש. בחרו סיסמה אחרת.";
  if (/validate email|email address.*invalid/.test(m)) return "כתובת האימייל אינה תקינה. בדקו אותה ונסו שוב.";
  return "";
}

export function authErrorHe(raw: string | undefined | null): string {
  const m = (raw || "").toLowerCase();
  if (/invalid login credentials|invalid credentials/.test(m)) {
    return "אימייל או סיסמה שגויים. נסו שוב.";
  }
  if (/email not confirmed|not confirmed|confirm your email/.test(m)) {
    return "החשבון עדיין לא אומת. בדקו את תיבת המייל שלכם.";
  }
  if (/banned/.test(m)) {
    return "החשבון הזה חסום. התקשרו אלינו ונבדוק.";
  }
  if (/for security purposes|rate limit|too many|after \d+ seconds|try again/.test(m)) {
    return "יותר מדי ניסיונות. המתינו רגע ונסו שוב.";
  }
  const typed = inputErrorHe(m);
  if (typed) return typed;
  // Not our server answered but the page of a filter or of some WiFi: "Unexpected token '<' …
  // is not valid JSON". The "token" in it made an old link of that, for one who only signs in.
  if (/json/.test(m)) return "שגיאת רשת. בדקו את החיבור ונסו שוב.";
  if (/expired|invalid|not found|token|session/.test(m)) {
    return "הקישור אינו תקף או שפג תוקפו. בקשו קישור חדש.";
  }
  if (/email logins are disabled|signups? not allowed|disabled/.test(m)) {
    return "התחברות עם אימייל אינה זמינה כרגע. פנו אלינו בטלפון.";
  }
  // "Load failed" is how Safari says that there is no network.
  if (/network|failed to fetch|fetch|load failed/.test(m)) {
    return "שגיאת רשת. בדקו את החיבור ונסו שוב.";
  }
  return "אירעה שגיאה. נסו שוב מאוחר יותר.";
}
