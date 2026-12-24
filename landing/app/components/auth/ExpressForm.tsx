"use client";

// "לקוח קיים" — the fourth tab of the customer entry screen (ff_rivhit_express).
//
// The owner's existing customers kept getting lost in the full registration
// form. Someone who is already a customer in Rivhit types his ח״פ or phone and
// his name; if the site finds his card he picks a password and is in — his
// account is opened already linked to his Rivhit card, with his prices. If the
// card is not found he is told "לא קיים ברווחית" and sent to the normal
// registration. From then on the phone keeps him signed in; on a new phone he
// signs in with phone + password (lib/phoneLogin.ts).
//
// All matching, the captcha and the account itself are server-side in
// supabase/functions/rivhit-express; this form only collects and shows.

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import PasswordInput from "../PasswordInput";
import Turnstile from "../Turnstile";
import { supabase } from "../../../lib/supabaseClient";
import { useAuth } from "../../../lib/auth";
import { isTurnstileConfigured } from "../../../lib/turnstile";
import { canonPhone, cleanInput } from "../../../lib/phoneLogin";
import { phoneToKeep } from "../../../lib/signupForm";
import s from "./auth.module.css";
import { CONTACT } from "../SiteHeader";
import type { AuthTab } from "./AuthShell";
import { shown } from "./shown";

type Option = { ticket: string; label: string; city: string };
type Step =
  | { kind: "search" }
  | { kind: "not_found" }
  | { kind: "already_linked" }
  | { kind: "blocked" }
  | { kind: "created" }
  | { kind: "found"; options: Option[] };

/** The phone he will sign in with, as digits. "" when it is not a whole number, or not one
 *  the sign-in can be made of (a ח״פ, 1-700, a number from abroad). */
const phoneToSignInWith = (raw: string): string => {
  const phone = phoneToKeep(raw);
  return canonPhone(phone) ? phone : "";
};

async function callExpress(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { data, error } = await supabase.functions.invoke("rivhit-express", { body });
  if (!error) return (data as Record<string, unknown>) ?? {};
  // A non-2xx answer carries its Hebrew message in the body.
  try {
    const j = await (error as { context?: Response }).context?.json();
    if (j && typeof j === "object") return j as Record<string, unknown>;
  } catch { /* fall through */ }
  return { error: "שגיאת רשת. בדקו את החיבור ונסו שוב." };
}

export default function ExpressForm({ onSwitch }: { onSwitch: (t: AuthTab) => void }) {
  const router = useRouter();
  const { session } = useAuth();
  useEffect(() => {
    if (session) router.replace("/catalog");
  }, [session, router]);

  const [ident, setIdent] = useState("");
  const [first, setFirst] = useState("");
  const [last, setLast] = useState("");
  const [step, setStep] = useState<Step>({ kind: "search" });
  const [choice, setChoice] = useState(0);
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const turnstileConfigured = isTurnstileConfigured();
  const [token, setToken] = useState<string | null>(null);
  const [tsKey, setTsKey] = useState(0);
  const resetTurnstile = () => { setToken(null); setTsKey((k) => k + 1); };

  const panelRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (step.kind === "search") return;
    panelRef.current?.focus();
    // Two or more businesses are higher than a small phone. Then the browser does not
    // move, and he sees the middle of the answer: up to its title.
    const title = document.querySelector("#auth-panel h1");
    if (title && title.getBoundingClientRect().top < parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop)) title.scrollIntoView();
  }, [step.kind]);

  const onSearch = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError("");
    // What the fields show is what is searched for (see shown.ts).
    const seen = shown(e.currentTarget);
    setIdent(seen.ident);
    setFirst(seen.first);
    setLast(seen.last);
    // Asked for here: on the next screen they are missing, and there is no field for them.
    if (!seen.first.trim() || !seen.last.trim()) {
      setError("מלאו שם פרטי ושם משפחה.");
      return;
    }
    if (!turnstileConfigured || !token) {
      setError(turnstileConfigured ? "אנא השלימו את אימות האבטחה כדי להמשיך." : "אימות האבטחה אינו זמין כרגע. נסו שוב מאוחר יותר או הירשמו רגיל.");
      return;
    }
    setBusy(true);
    const r = await callExpress({ action: "lookup", ident: cleanInput(seen.ident), turnstileToken: token });
    setBusy(false);
    resetTurnstile(); // the token is spent either way
    if (typeof r.error === "string") { setError(r.error); return; }
    if (r.status === "not_found") { setStep({ kind: "not_found" }); return; }
    if (r.status === "already_linked") { setStep({ kind: "already_linked" }); return; }
    if (r.status === "blocked") { setStep({ kind: "blocked" }); return; }
    if (r.status === "found" && Array.isArray(r.options) && r.options.length > 0) {
      setChoice(0);
      // The phone he typed is the obvious one to sign in with; a ח״פ is not.
      setPhone(phoneToSignInWith(seen.ident));
      setStep({ kind: "found", options: r.options as Option[] });
      return;
    }
    setError("החיפוש נכשל. נסו שוב בעוד רגע.");
  };

  const onCreate = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (step.kind !== "found") return;
    setError("");
    const seen = shown(e.currentTarget);
    const { password } = seen;
    // This phone is the name of the account. With a digit missing it was opened all the
    // same, and at the next sign-in his real number did not exist.
    const phone = phoneToSignInWith(seen.phone);
    setPhone(phone || seen.phone);
    setPassword(password);
    if (!phone) { setError("הקלידו מספר טלפון מלא, למשל 050-1234567 — איתו תתחברו."); return; }
    if (password.length < 6) { setError("הסיסמה צריכה להיות באורך 6 תווים לפחות."); return; }
    setBusy(true);
    const r = await callExpress({
      action: "create",
      ticket: step.options[choice]?.ticket,
      first_name: first.trim(),
      last_name: last.trim(),
      phone,
      password,
    });
    if (typeof r.error === "string") {
      setBusy(false);
      if (r.status === "already_linked") { setStep({ kind: "already_linked" }); return; }
      if (r.status === "blocked") { setStep({ kind: "blocked" }); return; }
      // "Search again" (20 minutes have passed): back to the search, where he can.
      if (r.error.includes("חפשו שוב")) setStep({ kind: "search" });
      setError(r.error);
      return;
    }
    if (r.ok === true && typeof r.login_email === "string") {
      const { error: sErr } = await supabase.auth.signInWithPassword({ email: r.login_email, password });
      if (!sErr) { router.replace("/catalog"); return; }
      // The account exists; only the automatic sign-in failed. Say so here —
      // and hand the phone to the login tab, which pre-fills it.
      setBusy(false);
      try { localStorage.setItem("kt_last_email", phone); } catch { /* ignore */ }
      setStep({ kind: "created" });
      return;
    }
    setBusy(false);
    setError("פתיחת החשבון נכשלה. נסו שוב בעוד רגע.");
  };

  const errorBox = error && (
    <div role="alert" className={s.alert}>
      {error}
    </div>
  );
  const callUs = (
    <a href={`tel:${CONTACT.phone.replace(/\D/g, "")}`} dir="ltr" className={s.inlineLink}>{CONTACT.phone}</a>
  );
  const again = () => { setStep({ kind: "search" }); setError(""); };

  if (step.kind === "not_found") {
    return (
      <div ref={panelRef} tabIndex={-1} role="status" className={s.statusPanel}>
        <p className={`${s.statusTitle} ${s.statusBad}`}>לא קיים ברווחית</p>
        <p className={s.body}>
          לא מצאנו כרטיס לקוח עם הח״פ או הטלפון <span dir="ltr" className={s.strong}>{ident.trim()}</span>. אפשר לפתוח חשבון רגיל — זה לוקח דקה.
        </p>
        <button type="button" onClick={() => onSwitch("register")} className={s.primary}>להרשמה</button>
        <p className={s.center} style={{ margin: 0 }}>
          <button type="button" onClick={again} className={s.linkBtn}>לנסות מספר אחר</button>
        </p>
      </div>
    );
  }

  if (step.kind === "created") {
    return (
      <div ref={panelRef} tabIndex={-1} role="status" className={s.statusPanel}>
        <p className={`${s.statusTitle} ${s.statusOk}`}>✓ החשבון נפתח</p>
        <p className={s.body}>
          התחברו עכשיו עם מספר הטלפון <span dir="ltr" className={s.strong}>{phone}</span> והסיסמה שבחרתם.
        </p>
        <button type="button" onClick={() => onSwitch("login")} className={s.primary}>להתחברות</button>
      </div>
    );
  }

  if (step.kind === "blocked") {
    return (
      <div ref={panelRef} tabIndex={-1} role="status" className={s.statusPanel}>
        <p className={s.statusTitle}>צריך לדבר איתנו</p>
        <p className={s.body}>
          לכרטיס הזה לא ניתן להיכנס בדרך המהירה. התקשרו אלינו ונסדר לכם חשבון: {callUs}
        </p>
        <button type="button" onClick={() => onSwitch("register")} className={s.primary}>להרשמה רגילה</button>
      </div>
    );
  }

  if (step.kind === "already_linked") {
    return (
      <div ref={panelRef} tabIndex={-1} role="status" className={s.statusPanel}>
        <p className={s.statusTitle}>כבר יש לכם חשבון באתר</p>
        <p className={s.body}>
          התחברו עם האימייל או הטלפון שאיתו נרשמתם. שכחתם את הסיסמה? התקשרו אלינו: {callUs}
        </p>
        <button type="button" onClick={() => onSwitch("login")} className={s.primary}>להתחברות</button>
        <p className={s.center} style={{ margin: 0 }}>
          <button type="button" onClick={again} className={s.linkBtn}>לנסות מספר אחר</button>
        </p>
      </div>
    );
  }

  if (step.kind === "found") {
    const many = step.options.length > 1;
    return (
      <div ref={panelRef} tabIndex={-1} className={s.statusPanel} style={{ gap: 0 }}>
        <p role="status" className={`${s.statusTitle} ${s.statusOk}`} style={{ marginBottom: "0.6rem" }}>
          ✓ מצאנו אתכם ברווחית
        </p>
        <p className={s.body} style={{ marginBottom: "1.2rem" }}>
          עוד צעד אחד: מספר טלפון וסיסמה. מעכשיו האתר יזכור אתכם במכשיר הזה.
        </p>
        <form onSubmit={onCreate} className={s.form}>
          {!many && step.options[0].label && (
            // Whose card it is, masked by the server: enough to know whether "זה לא העסק שלי" is true.
            <p className={s.body}>העסק: <span className={s.strong}>{step.options[0].label}</span></p>
          )}
          {many && (
            <fieldset className={s.fieldset}>
              <legend className={s.label}>איזה מהעסקים שלכם?</legend>
              {step.options.map((o, i) => (
                <label key={o.ticket} className={s.radioRow}>
                  <input type="radio" name="express-card" checked={choice === i} onChange={() => setChoice(i)} />
                  <span>{o.label}{o.city ? ` · ${o.city}` : ""}</span>
                </label>
              ))}
            </fieldset>
          )}
          <label className={s.field}>
            <span className={s.label}>מספר טלפון (איתו תתחברו)</span>
            <input type="tel" inputMode="tel" autoComplete="tel" dir="ltr" required data-k="phone" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="מספר הנייד שלכם" className={s.input} />
          </label>
          <div className={s.field}>
            <label htmlFor="express-password" className={s.label}>בחרו סיסמה (לפחות 6 תווים)</label>
            <PasswordInput id="express-password" autoComplete="new-password" required data-k="password" value={password} onChange={(e) => setPassword(e.target.value)} className={s.input} />
          </div>
          {errorBox}
          <button type="submit" disabled={busy} className={s.primary}>{busy ? "רגע…" : "כניסה לאתר"}</button>
        </form>
        <p className={s.center}>
          <button type="button" onClick={again} className={s.linkBtn}>זה לא העסק שלי</button>
        </p>
      </div>
    );
  }

  return (
    <>
      <p className={s.intro}>
        כבר קונים אצלנו? אין צורך בהרשמה מלאה — הקלידו ח״פ או טלפון ושם, ונמצא אתכם ברווחית.
      </p>
      <form onSubmit={onSearch} className={s.form}>
        <label className={s.field}>
          <span className={s.label}>ח״פ או מספר טלפון</span>
          <input inputMode="numeric" autoComplete="off" dir="ltr" required data-k="ident" value={ident} onChange={(e) => setIdent(e.target.value)} className={s.input} />
        </label>
        <div className={s.twoCol}>
          <label className={s.field}>
            <span className={s.label}>שם פרטי</span>
            <input autoComplete="given-name" required data-k="first" value={first} onChange={(e) => setFirst(e.target.value)} className={s.input} />
          </label>
          <label className={s.field}>
            <span className={s.label}>שם משפחה</span>
            <input autoComplete="family-name" required data-k="last" value={last} onChange={(e) => setLast(e.target.value)} className={s.input} />
          </label>
        </div>
        <Turnstile key={tsKey} onToken={setToken} action="express" />
        {errorBox}
        <button type="submit" disabled={!token || busy} className={s.primary}>{busy ? "מחפש…" : "חיפוש ברווחית"}</button>
      </form>
      <p className={s.center}>
        לקוחות חדשים?{" "}
        <button type="button" onClick={() => onSwitch("register")} className={s.linkBtn}>פתיחת חשבון לקוח</button>
      </p>
    </>
  );
}

