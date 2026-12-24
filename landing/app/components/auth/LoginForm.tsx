"use client";

// The sign-in form — the "התחברות" tab of the single customer entry screen
// (see AuthShell). Renders the card's contents only; the page chrome belongs
// to the shell.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import PasswordInput from "../PasswordInput";
import { supabase } from "../../../lib/supabaseClient";
import { useAuth } from "../../../lib/auth";
import { authErrorHe } from "../../../lib/authErrors";
import s from "./auth.module.css";
import { featureFlags } from "../../../lib/featureFlags";
import { loginIdentifier } from "../../../lib/phoneLogin";
import type { AuthTab } from "./AuthShell";

// Accounts opened through "לקוח קיים" sign in with their phone (ff_rivhit_express).
const PHONE_LOGIN = featureFlags.ff_rivhit_express;

export default function LoginForm({ onSwitch }: { onSwitch: (t: AuthTab) => void }) {
  const router = useRouter();
  const { session } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (session) router.replace("/catalog");
  }, [session, router]);

  // What he typed before the code was here: the fields show it, and nobody knows of it yet.
  const form = useRef<HTMLFormElement>(null);
  useLayoutEffect(() => {
    const [name, secret] = form.current?.querySelectorAll("input") ?? [];
    if (name?.value) setEmail(name.value);
    if (secret?.value) setPassword(secret.value);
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

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const { error: err } = await supabase.auth.signInWithPassword({
        email: PHONE_LOGIN ? loginIdentifier(email) : email.trim().toLowerCase(),
        password,
      });
      if (err) {
        setError(authErrorHe(err.message));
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

      <form ref={form} onSubmit={onSubmit} className={s.form}>
        <label className={s.field}>
          <span className={s.label}>{PHONE_LOGIN ? "אימייל או טלפון" : "אימייל"}</span>
          <input
            type={PHONE_LOGIN ? "text" : "email"}
            autoComplete={PHONE_LOGIN ? "username" : "email"}
            inputMode={PHONE_LOGIN ? "text" : "email"}
            dir={PHONE_LOGIN ? "ltr" : undefined}
            required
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
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={s.input}
          />
        </div>

        {error && (
          <div role="alert" className={s.alert}>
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

