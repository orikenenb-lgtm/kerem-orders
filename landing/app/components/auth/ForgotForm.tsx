"use client";

// "שכחתי סיסמה" — the third tab of the single customer entry screen. Sends
// the reset email; the link inside it opens /reset/, which stays a page of
// its own because it is reached from the email, never handed out by hand.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { supabase } from "../../../lib/supabaseClient";
import { authErrorHe } from "../../../lib/authErrors";
import s from "./auth.module.css";
import { featureFlags } from "../../../lib/featureFlags";
import { PHONE_DISPLAY, PHONE_TEL } from "../../../lib/config";
import { canonPhone, cleanInput } from "../../../lib/phoneLogin";
import type { AuthTab } from "./AuthShell";
import { showAnswer, shown, toSight } from "./shown";

// A phone account (ff_rivhit_express) has no mailbox to send a reset link to.
const PHONE_LOGIN = featureFlags.ff_rivhit_express;

/** These two get our phone number after them, to press. The owner can set a new password for a
 *  phone account himself (ניהול ← לקוחות), not for one with an email: there no such promise. */
const CALL_US = [
  "לחשבון שנפתח עם מספר טלפון אין קישור באימייל. התקשרו אלינו ונאפס לכם את הסיסמה: ",
  "לא הצלחנו לשלוח את המייל. התקשרו אלינו ונעזור לכם להיכנס: ",
];

export default function ForgotForm({ onSwitch }: { onSwitch: (t: AuthTab) => void }) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");

  // What he typed before the code was here (see shown.ts).
  const form = useRef<HTMLFormElement>(null);
  useLayoutEffect(() => {
    const seen = shown(form.current);
    if (seen.email) setEmail(seen.email);
  }, []);
  const answer = useRef<HTMLDivElement>(null);
  useEffect(() => { if (sent) showAnswer(answer.current); }, [sent]);

  const onSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError("");
    const seen = shown(e.currentTarget).email;
    setEmail(seen);
    const address = cleanInput(seen).toLowerCase();
    if (PHONE_LOGIN && !address.includes("@") && canonPhone(address)) {
      setError(CALL_US[0]);
      return;
    }
    // The rule of the signup function, so no real account is refused. Without it "dana@gmail"
    // is answered with "we sent it", and he waits for a mail that nobody sends.
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
      setError(PHONE_LOGIN && !address.includes("@") ? "הקלידו כתובת אימייל מלאה או מספר טלפון מלא." : "כתובת האימייל אינה תקינה. בדקו אותה ונסו שוב.");
      return;
    }
    setBusy(true);
    try {
      // Absolute URL back to /reset, honoring the GitHub Pages basePath.
      const base = process.env.NEXT_PUBLIC_BASE_PATH || "";
      const redirectTo = `${window.location.origin}${base}/reset/`;
      const { error: err } = await supabase.auth.resetPasswordForEmail(address, { redirectTo });
      if (err) {
        // Nothing is wrong with his address: our mail service does not work, or is not set up.
        setError(/not authorized|error sending/i.test(err.message) ? CALL_US[1] : authErrorHe(err.message));
        setBusy(false);
        return;
      }
      // Always report success — never reveal whether an address is registered.
      setSent(true);
    } catch {
      setError("שגיאת רשת. בדקו את החיבור ונסו שוב.");
    } finally {
      setBusy(false);
    }
  };

  if (sent) {
    return (
      <div ref={answer} tabIndex={-1} role="status" className={s.statusPanel} style={{ gap: 0 }}>
        <p className={s.intro}>
          ✉️ אם קיים חשבון עם הכתובת הזו — נשלח אליה מייל עם קישור לאיפוס הסיסמה.
          בדקו גם בתיקיית הספאם. הקישור תקף לזמן מוגבל.
        </p>
        <button type="button" onClick={() => onSwitch("login")} className={`${s.linkBtn} ${s.backLink}`}>
          → חזרה להתחברות
        </button>
      </div>
    );
  }

  return (
    <>
      <p className={s.intro}>
        {PHONE_LOGIN
          ? "הזינו את האימייל או הטלפון שאיתם אתם מתחברים. לאימייל נשלח קישור לבחירת סיסמה חדשה."
          : "הזינו את האימייל שאיתו נרשמתם, ונשלח אליכם קישור לבחירת סיסמה חדשה."}
      </p>
      {/* method="dialog": see LoginForm. */}
      <form ref={form} method="dialog" onSubmit={onSubmit} className={s.form}>
        <label className={s.field}>
          <span className={s.label}>{PHONE_LOGIN ? "אימייל או טלפון" : "אימייל"}</span>
          <input type={PHONE_LOGIN ? "text" : "email"} autoComplete="email" inputMode={PHONE_LOGIN ? "text" : "email"} dir={PHONE_LOGIN ? "ltr" : undefined} autoCapitalize="none" autoCorrect="off" spellCheck={false} required data-k="email" value={email} onChange={(e) => setEmail(e.target.value)} className={s.input} />
        </label>

        {error && (
          <div ref={toSight} role="alert" className={s.alert}>
            {error}
            {CALL_US.includes(error) && <a href={`tel:${PHONE_TEL}`} dir="ltr" className={s.inlineLink}>{PHONE_DISPLAY}</a>}
          </div>
        )}

        <button type="submit" disabled={busy} className={s.primary}>
          {busy ? "שולח…" : "שליחת קישור לאיפוס"}
        </button>
      </form>
      <p className={s.center}>
        נזכרתם?{" "}
        <button type="button" onClick={() => onSwitch("login")} className={s.linkBtn}>להתחברות</button>
      </p>
    </>
  );
}

