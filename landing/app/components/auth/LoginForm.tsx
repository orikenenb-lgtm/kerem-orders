"use client";

// The sign-in form — the "התחברות" tab of the single customer entry screen
// (see AuthShell). Renders the card's contents only; the page chrome belongs
// to the shell.

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import PasswordInput from "../PasswordInput";
import { supabase } from "../../../lib/supabaseClient";
import { useAuth } from "../../../lib/auth";
import { authErrorHe } from "../../../lib/authErrors";
import s from "./auth.module.css";
import { featureFlags } from "../../../lib/featureFlags";
import { loginIdentifier } from "../../../lib/phoneLogin";
import type { AuthTab } from "./AuthShell";
import { shown, toSight } from "./shown";

// Accounts opened through "לקוח קיים" sign in with their phone (ff_rivhit_express).
const PHONE_LOGIN = featureFlags.ff_rivhit_express;

// /login/?ended=1: a page sent him here because his sign-in was over, not because he is new.
const never = () => () => {};
const hasEnded = () => new URLSearchParams(window.location.search).has("ended");

export default function LoginForm({ onSwitch }: { onSwitch: (t: AuthTab) => void }) {
  const router = useRouter();
  const { session } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const ended = useSyncExternalStore(never, hasEnded, () => false);

  useEffect(() => {
    if (session) router.replace("/catalog");
  }, [session, router]);

  // What he typed before the code was here: the fields show it, and nobody knows of it yet.
  const form = useRef<HTMLFormElement>(null);
  useLayoutEffect(() => {
    const seen = shown(form.current);
    if (seen.email) setEmail(seen.email);
    if (seen.password) setPassword(seen.password);
  }, []);

  // Email handed off from the register tab (account already existed etc.)
  useEffect(() => {
    try {
      const last = localStorage.getItem("kt_last_email");
      if (last) {
        setEmail(last);
        localStorage.removeItem("kt_last_email");
      }
    } catch {
      /* ignore */
    }
  }, []);

  const onSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError("");
    // What the fields show is what he signs in with (see shown.ts).
    const seen = shown(e.currentTarget);
    setEmail(seen.email);
    setPassword(seen.password);
    setBusy(true);
    try {
      const { error: err } = await supabase.auth.signInWithPassword({
        email: PHONE_LOGIN ? loginIdentifier(seen.email) : seen.email.trim().toLowerCase(),
        password: seen.password,
      });
      if (err) {
        // The field takes a phone too, but only accounts of "לקוח קיים" have one: whoever
        // registered with an email tried his own phone and the right password again and again.
        setError(PHONE_LOGIN && !seen.email.includes("@") && /invalid login credentials/i.test(err.message)
          ? "מספר הטלפון או הסיסמה שגויים. נרשמתם עם אימייל? הקלידו את האימייל במקום הטלפון."
          : authErrorHe(err.message));
        setBusy(false);
        return;
      }
      router.replace("/catalog");
    } catch {
      setError("שגיאת רשת. בדקו את החיבור ונסו שוב.");
      setBusy(false);
    }
  };

  return (
    <>
      <p className={s.intro}>
        ברוכים השבים לכרם טויס.
      </p>
      {ended && (
        <p role="status" className={s.notice}>ההתחברות הסתיימה. התחברו שוב — העגלה שלכם שמורה.</p>
      )}

      {/* method="dialog": pressed before the code of the page is here, the browser does
          nothing. Otherwise it would load the page again, and empty what he typed. */}
      <form ref={form} method="dialog" onSubmit={onSubmit} className={s.form}>
        <label className={s.field}>
          <span className={s.label}>{PHONE_LOGIN ? "אימייל או טלפון" : "אימייל"}</span>
          <input
            type={PHONE_LOGIN ? "text" : "email"}
            autoComplete={PHONE_LOGIN ? "username" : "email"}
            inputMode={PHONE_LOGIN ? "text" : "email"}
            dir={PHONE_LOGIN ? "ltr" : undefined}
            // A name to sign in with, not a sentence: no capital, no corrections.
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            required
            data-k="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={s.input}
          />
        </label>
        {/* Explicit htmlFor label: PasswordInput also renders the show/hide
            button, and an implicit label must not wrap that second control. */}
        <div className={s.field}>
          <label htmlFor="login-password" className={s.label}>סיסמה</label>
          <PasswordInput
            id="login-password"
            autoComplete="current-password"
            required
            data-k="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={s.input}
          />
        </div>

        {error && (
          <div ref={toSight} role="alert" className={s.alert}>
            {error}
          </div>
        )}

        <button type="submit" disabled={busy} className={s.primary}>
          {busy ? "רגע…" : "התחברות"}
        </button>
      </form>

      <p className={s.center}>
        <button type="button" onClick={() => onSwitch("forgot")} className={s.linkBtn}>
          שכחתם סיסמה?
        </button>
      </p>

      {PHONE_LOGIN && (
        <p className={`${s.center} ${s.centerTight}`}>
          כבר קונים אצלנו ועוד אין לכם חשבון באתר?{" "}
          <button type="button" onClick={() => onSwitch("express")} className={s.linkBtn}>
            כניסה מהירה עם ח״פ או טלפון
          </button>
        </p>
      )}

      <p className={`${s.center} ${s.centerTight}`}>
        עוד אין לכם חשבון?{" "}
        <button type="button" onClick={() => onSwitch("register")} className={s.linkBtn}>
          פתיחת חשבון לקוח
        </button>
      </p>
    </>
  );
}

