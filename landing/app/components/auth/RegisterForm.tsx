"use client";

// The registration form — the "הרשמה" tab of the single customer entry
// screen (see AuthShell). It renders only the card's contents; the page
// chrome (header, card, tab bar, footer) belongs to the shell.

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import PasswordInput from "../PasswordInput";
import Turnstile from "../Turnstile";
import { supabase } from "../../../lib/supabaseClient";
import { SUPABASE_KEY, SUPABASE_URL } from "../../../lib/supabaseUrl";
import { useAuth } from "../../../lib/auth";
import { featureFlags } from "../../../lib/featureFlags";
import { cleanInput, isPhoneLoginEmail } from "../../../lib/phoneLogin";
import { digits, isVatNumber, phoneToKeep, SIGNUP_FAILED, signupRefusal } from "../../../lib/signupForm";
import s from "./auth.module.css";
import type { AuthTab } from "./AuthShell";
import { fillEmpty, showAnswer, shown, toSight } from "./shown";
import { isTurnstileConfigured, canSubmitSignup } from "../../../lib/turnstile";
import { currentUid } from "../../../lib/identity";
import { afterLogin } from "../../../lib/wanted";

// Wave 4: address fields in the registration form. With the flag OFF the page
// renders and behaves exactly as before — none of the new code paths run.
const ADDR = featureFlags.ff_register_address;

// Draft persistence (flag-on): everything the customer typed (except the
// password) is kept here so leaving the page mid-registration loses nothing.
const DRAFT_KEY = "kt_reg_draft";

// Top Israeli cities/towns for the city autocomplete. A native <datalist> —
// simple, accessible, and the browser handles filtering as you type.
const CITY_LIST = [
  "ירושלים",
  "תל אביב-יפו",
  "חיפה",
  "ראשון לציון",
  "פתח תקווה",
  "אשדוד",
  "נתניה",
  "באר שבע",
  "בני ברק",
  "חולון",
  "רמת גן",
  "אשקלון",
  "רחובות",
  "בת ים",
  "בית שמש",
  "כפר סבא",
  "הרצליה",
  "חדרה",
  "מודיעין-מכבים-רעות",
  "נצרת",
  "לוד",
  "רמלה",
  "רעננה",
  "רהט",
  "הוד השרון",
  "גבעתיים",
  "קריית אתא",
  "נהריה",
  "אום אל-פחם",
  "קריית גת",
  "אילת",
  "ראש העין",
  "עכו",
  "אלעד",
  "כרמיאל",
  "עפולה",
  "נס ציונה",
  "טבריה",
  "יבנה",
  "מודיעין עילית",
  "ביתר עילית",
  "קריית מוצקין",
  "קריית ים",
  "קריית ביאליק",
  "קריית אונו",
  "שפרעם",
  "דימונה",
  "טייבה",
  "נתיבות",
  "אופקים",
  "טירה",
  "סח'נין",
  "יהוד-מונוסון",
  "באקה אל-גרביה",
  "צפת",
  "גבעת שמואל",
  "קריית שמונה",
  "טמרה",
  "מגדל העמק",
  "ערד",
  "טירת כרמל",
  "נשר",
  "קלנסווה",
  "מעלה אדומים",
  "גני תקווה",
  "אור יהודה",
  "שדרות",
  "יקנעם עילית",
  "כפר יונה",
  "גדרה",
  "זכרון יעקב",
  "אריאל",
  "בית שאן",
  "מבשרת ציון",
  "אור עקיבא",
  "נוף הגליל",
  "כפר קאסם",
  "קריית מלאכי",
  "מעלות-תרשיחא",
  "פרדס חנה-כרכור",
];

const PASSWORD_MATCH_ERROR = "הסיסמאות אינן תואמות — בדקו את שני השדות";

// What is wrong with a field: the same rules when he leaves it and when he sends.
// The number without a hyphen: a small phone breaks the line there.
const CHECKS = {
  phone: (v: string) => (phoneToKeep(v) ? undefined : "מספר טלפון לא תקין — כתבו מספר מלא, למשל 0501234567"),
  vat_number: (v: string) => (isVatNumber(v) ? undefined : "מספר לא תקין — צריך 9 ספרות"),
  house_number: (v: string) => (v.trim() ? undefined : "צריך למלא מספר בית"),
};

export default function RegisterForm({ onSwitch }: { onSwitch: (t: AuthTab) => void }) {
  const router = useRouter();
  const { session } = useAuth();
  const [form, setForm] = useState({
    business_name: "",
    full_name: "",
    vat_number: "",
    phone: "",
    email: "",
    password: "",
    // Wave 4 address fields — rendered and sent only when the flag is on.
    city: "",
    street: "",
    house_number: "",
    zip_code: "",
    delivery_notes: "",
  });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // After a successful signup we show an email-verification screen instead of
  // logging the user in (the account is unconfirmed until they click the link).
  const [submittedEmail, setSubmittedEmail] = useState<string | null>(null);
  // Turnstile: the fresh single-use token + widget state. `turnstileResetKey`
  // remounts the widget (via React key) to get a NEW token after a failed
  // submit, since a Turnstile token can be used only once.
  const turnstileConfigured = isTurnstileConfigured();
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);
  // Move focus to the success screen when it appears, so keyboard users don't
  // lose their place when the form (and the focused submit button) unmounts.
  const successRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (submittedEmail) showAnswer(successRef.current);
  }, [submittedEmail]);
  // Single source of truth for whether the form may submit (mirrors the pure
  // canSubmitSignup rule: configured + solved non-empty token + not busy).
  const submitAllowed = canSubmitSignup({
    configured: turnstileConfigured,
    formValid: true, // required-field validity is enforced natively by the inputs
    busy,
    state: { status: turnstileToken ? "solved" : "ready", token: turnstileToken },
  });
  // Confirm-password lives outside `form`: it is never sent anywhere, never
  // drafted to localStorage — it exists only to catch typos before submit.
  const [password2, setPassword2] = useState("");
  // Per-field messages shown under the inputs (all but password2: flag-on).
  const [fieldErrors, setFieldErrors] = useState<{
    phone?: string;
    vat_number?: string;
    house_number?: string;
    password2?: string;
  }>({});

  // What he typed before the code was here (see shown.ts).
  const formRef = useRef<HTMLFormElement>(null);
  useLayoutEffect(() => {
    const { password2: again, ...seen } = shown(formRef.current);
    if (Object.values(seen).some(Boolean)) setForm((f) => ({ ...f, ...seen }));
    if (again) setPassword2(again);
  }, []);

  // Already signed in: to the screen that he asked for, or the catalogue.
  useEffect(() => {
    if (session) router.replace(afterLogin(currentUid()));
  }, [session, router]);

  // Restore a saved draft on first load (flag-on only; password never saved).
  useEffect(() => {
    if (!ADDR) return;
    try {
      const raw = localStorage.getItem(DRAFT_KEY);
      if (!raw) return;
      const back = fillEmpty(formRef.current, JSON.parse(raw) as Record<string, unknown>);
      setForm((f) => ({ ...f, ...back }));
    } catch {
      /* corrupt draft or blocked storage — just start clean */
    }
  }, []);

  // Save a draft ~400ms after the customer stops typing (flag-on only).
  // Not once the account is there: a draft that was still on its way would come back
  // after it was deleted, and the next person on this phone would find it in the form.
  const opened = useRef(false);
  useEffect(() => {
    if (!ADDR) return;
    const t = setTimeout(() => {
      if (opened.current) return;
      try {
        localStorage.setItem(
          DRAFT_KEY,
          JSON.stringify({
            business_name: form.business_name,
            full_name: form.full_name,
            vat_number: form.vat_number,
            phone: form.phone,
            email: form.email,
            city: form.city,
            street: form.street,
            house_number: form.house_number,
            zip_code: form.zip_code,
            delivery_notes: form.delivery_notes,
          })
        );
      } catch {
        /* storage unavailable — drafts are best-effort */
      }
    }, 400);
    return () => clearTimeout(t);
  }, [form]);

  const set =
    (k: keyof typeof form) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      // A copied address may bring marks along that nobody sees, and for them the
      // browser itself refuses an email that looks right.
      if (k === "email" && cleanInput(e.target.value) !== e.target.value) e.target.value = cleanInput(e.target.value);
      setForm((f) => ({ ...f, [k]: e.target.value }));
      // Put right, the red line goes at once. When it only went as he left the field, he
      // left it by pressing the button: the page moved up under his finger, and the press
      // was lost.
      if (k in CHECKS && !CHECKS[k as keyof typeof CHECKS](e.target.value)) setFieldErrors((p) => ({ ...p, [k]: undefined }));
    };

  // Checks run when leaving a field (blur) — not on every keystroke. The text is
  // taken from the field: when Chrome fills in the whole form it also leaves every
  // field, before `form` has the new text. An empty field is not wrong yet.
  const onLeave = (k: keyof typeof CHECKS) => (e: React.FocusEvent<HTMLInputElement>) => {
    const v = e.target.value;
    setFieldErrors((p) => ({ ...p, [k]: k !== "house_number" && v.trim() === "" ? undefined : CHECKS[k](v) }));
  };

  // What gets sent to the signup function. Flag off: exactly the same six
  // keys as before. Flag on: the address fields ride along in the same object
  // (the function stores the columns it knows and ignores anything else), and
  // phone and ח״פ go as plain digits: the shop finds and dials them like that.
  // The Turnstile token is always attached — the hardened signup requires it.
  const signupBody = (f: typeof form) => ({
    ...(ADDR
      ? { ...f, phone: phoneToKeep(f.phone), vat_number: digits(f.vat_number) }
      : {
          business_name: f.business_name,
          full_name: f.full_name,
          vat_number: f.vat_number,
          phone: f.phone,
          email: f.email,
          password: f.password,
        }),
    turnstileToken,
  });

  // Call the signup function; if the SDK path fails for any reason, fall back
  // to a plain fetch so a client-side SDK hiccup can never block registration.
  // "" = there is an account; otherwise what he reads (signupRefusal).
  const callSignup = async (body: ReturnType<typeof signupBody>): Promise<string> => {
    try {
      const { data, error: fnErr } = await supabase.functions.invoke("signup", {
        body,
      });
      if (!fnErr) return signupRefusal(data);
      const ctx = (fnErr as { context?: Response }).context;
      if (ctx && typeof ctx.json === "function") {
        try {
          // Not a 2xx: whatever it says, it is not an account.
          return signupRefusal(await ctx.json()) || SIGNUP_FAILED;
        } catch {
          /* fall through to direct fetch */
        }
      }
    } catch {
      /* fall through to direct fetch */
    }
    // The functions gateway requires the (public) anon key — same one the SDK
    // sends. Without it the fallback would always be rejected with a 401.
    const res = await fetch(`${SUPABASE_URL}/functions/v1/signup`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
      },
      body: JSON.stringify(body),
    });
    const answer: unknown = await res.json().catch(() => null); // null: not JSON
    return signupRefusal(answer) || (res.ok ? "" : SIGNUP_FAILED);
  };

  // Force a NEW captcha token: clear the used one and remount the widget.
  // Called after any failed submit — a Turnstile token is single-use.
  const resetTurnstile = () => {
    setTurnstileToken(null);
    setTurnstileResetKey((k) => k + 1);
  };

  const onSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError("");
    // What the fields show is what he sends.
    const { password2: again = "", ...seen } = shown(e.currentTarget);
    const f = { ...form, ...seen };
    if (JSON.stringify(f) !== JSON.stringify(form)) setForm(f);
    setPassword2(again);
    // One last look before sending. The two passwords must match in every flag
    // state (the confirm field renders in both branches of the form).
    const errs = {
      ...(ADDR
        ? { phone: CHECKS.phone(f.phone), vat_number: CHECKS.vat_number(f.vat_number), house_number: CHECKS.house_number(f.house_number) }
        : {}),
      password2: f.password === again ? undefined : PASSWORD_MATCH_ERROR,
    };
    setFieldErrors(errs);
    if (Object.values(errs).some(Boolean)) {
      // The button is at the end of a long form and the field may be far above it,
      // out of sight: he pressed again and again, and nothing happened. Go there.
      requestAnimationFrame(() => document.querySelector<HTMLElement>('#auth-panel [aria-invalid="true"]')?.focus());
      return;
    }
    // Reserved for phone accounts ("לקוח קיים"); the signup function refuses it too.
    if (isPhoneLoginEmail(f.email.trim())) {
      setError("כתובת האימייל אינה תקינה");
      return;
    }
    // Fail closed: never send without a fresh captcha token.
    if (!turnstileConfigured || !turnstileToken) {
      setError(
        turnstileConfigured
          ? "אנא השלימו את אימות האבטחה כדי להמשיך."
          : "אימות האבטחה אינו זמין כרגע. אי אפשר לפתוח חשבון — נסו שוב מאוחר יותר."
      );
      return;
    }
    setBusy(true);
    try {
      const refusal = await callSignup(signupBody(f));
      if (refusal) {
        setError(refusal);
        setBusy(false);
        resetTurnstile(); // token is spent — a retry needs a new one
        return;
      }
      if (ADDR) {
        // Signup succeeded — the draft is no longer needed.
        opened.current = true;
        try {
          localStorage.removeItem(DRAFT_KEY);
        } catch {
          /* ignore */
        }
      }
      // The account is created already confirmed (email_confirm: true), so the
      // customer is signed in right away with the credentials he just typed —
      // no second "log in" step. On success the session effect above sends him
      // to the catalogue. If the sign-in does not work for any reason (network,
      // rate limit), fall back to the "account opened, go to login" screen —
      // the account exists either way.
      const email = f.email.trim().toLowerCase();
      try {
        const { error: signInErr } = await supabase.auth.signInWithPassword({ email, password: f.password });
        if (!signInErr) {
          router.replace(afterLogin(currentUid()));
          return; // stay "busy" until the redirect lands
        }
      } catch {
        /* fall through to the manual login screen */
      }
      // Only now, for the login tab: written before the sign-in it stayed on the
      // phone, and the next person there found his address in the field.
      try {
        localStorage.setItem("kt_last_email", email);
      } catch {
        /* ignore */
      }
      setBusy(false);
      setSubmittedEmail(email);
    } catch {
      setError("שגיאת רשת. בדקו את החיבור ונסו שוב.");
      setBusy(false);
      resetTurnstile();
    }
  };

  // It used to promise that the site recognises him by the phone. It does not: a new
  // account is connected to his card by hand, on purpose (supabase/2026-10-agent-customers.sql).
  // The phone we know helps us find the card, and "לקוח קיים" is the way that is immediate.
  const phoneHint = featureFlags.ff_rivhit_express && (
    // Body colour, not dim: axe measured dim at 3.45:1 on white for this
    // small text — below the 4.5:1 minimum (see .hint).
    <p className={s.hint}>
      💡 כבר קונים אצלנו? כתבו את הטלפון שרשום אצלנו. כדי לראות מיד את המחירים שלכם, היכנסו בלשונית ״לקוח קיים״.
    </p>
  );

  // The name that belongs to the password, for the password manager. Chrome takes the
  // text field before the password: here the postal code or the street, and that is
  // what it filled in at the next sign-in. This field is never drawn, and is not a
  // text that somebody types (AutoUpdate.tsx).
  const usernameForBrowser = <input type="text" autoComplete="username" value={form.email} readOnly hidden data-autoupdate="ignore" />;
  // The red line goes as soon as they are the same, not at the next press.
  const passwordsMatch = form.password === password2;

  return (
    <>
          {submittedEmail ? (
            <div ref={successRef} tabIndex={-1} role="status" aria-live="polite" className={s.statusPanel}>
              <p className={s.body} style={{ fontSize: "1.05rem" }}>
                החשבון נפתח עבור{" "}
                <span dir="ltr" className={s.strong}>{submittedEmail}</span>
                {" "}— אפשר להתחבר עכשיו.
              </p>
              <p className={s.body} style={{ fontSize: "0.95rem" }}>
                שמרו את כתובת המייל והסיסמה — איתן מתחברים בכל פעם.
              </p>
              <button type="button" onClick={() => onSwitch("login")} className={s.primary}>
                מעבר להתחברות
              </button>
            </div>
          ) : (
          <>
          <p className={s.intro}>
            {/* This used to promise a verification link. None is ever sent:
                the signup function creates the account with email_confirm true
                precisely so a new customer can log in on the spot, and SMTP has
                never been exercised on this project. A promise the system does
                not keep sends the buyer to look for a mail that will not come
                and makes him doubt the account was created at all — so the copy
                now says what actually happens, which is also the better offer.
                If confirmation mail is ever turned on, this sentence and the
                success screen below both have to change with it. */}
            כמה פרטים וסיימתם — ואפשר להתחבר ולהזמין מיד, בלי לחכות לאישור במייל.
          </p>
          {featureFlags.ff_rivhit_express && (
            // Existing Rivhit customers have a shorter way in (ExpressForm).
            <p className={s.notice}>
              כבר קונים אצלנו?{" "}
              <button type="button" onClick={() => onSwitch("express")} className={s.linkBtn}>
                כניסה מהירה עם ח״פ או טלפון
              </button>
              {" "}— בלי למלא את כל הטופס.
            </p>
          )}

          <form ref={formRef} onSubmit={onSubmit} className={s.form}>
            {ADDR ? (
              <>
                <Field label="שם העסק / החנות" mark="req" data-k="business_name" defaultValue={form.business_name} onChange={set("business_name")} autoComplete="organization" required />
                <Field label="שם איש קשר" mark="req" data-k="full_name" defaultValue={form.full_name} onChange={set("full_name")} autoComplete="name" required />
                <Field
                  label="טלפון"
                  mark="req"
                  data-k="phone"
                  defaultValue={form.phone}
                  onChange={set("phone")}
                  onBlur={onLeave("phone")}
                  error={fieldErrors.phone}
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  dir="ltr"
                  required
                />
                {phoneHint}
                <Field label="אימייל" mark="req" data-k="email" defaultValue={form.email} onChange={set("email")} type="email" inputMode="email" autoComplete="email" dir="ltr" required />
                {/* No autocomplete token exists for a VAT number — leave it off
                    rather than teach the browser a wrong mapping. */}
                <Field
                  label="ח״פ / עוסק מורשה"
                  mark="req"
                  data-k="vat_number"
                  defaultValue={form.vat_number}
                  onChange={set("vat_number")}
                  onBlur={onLeave("vat_number")}
                  error={fieldErrors.vat_number}
                  inputMode="numeric"
                  autoComplete="off"
                  dir="ltr"
                  required
                />
                <Field label="עיר" mark="req" data-k="city" defaultValue={form.city} onChange={set("city")} list="kt-city-list" autoComplete="address-level2" required />
                <datalist id="kt-city-list">
                  {CITY_LIST.map((c) => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
                <Field label="רחוב" mark="req" data-k="street" defaultValue={form.street} onChange={set("street")} autoComplete="address-line1" required />
                <Field
                  label="מספר בית"
                  mark="req"
                  data-k="house_number"
                  defaultValue={form.house_number}
                  onChange={set("house_number")}
                  onBlur={onLeave("house_number")}
                  error={fieldErrors.house_number}
                  autoComplete="address-line2"
                  required
                />
                <Field label="מיקוד" mark="opt" data-k="zip_code" defaultValue={form.zip_code} onChange={set("zip_code")} inputMode="numeric" autoComplete="postal-code" dir="ltr" />
                <AreaField
                  label="הערות למשלוח"
                  mark="opt"
                  data-k="delivery_notes"
                  defaultValue={form.delivery_notes}
                  onChange={set("delivery_notes")}
                  placeholder="לדוגמה: להשאיר במחסן, לתאם טלפונית לפני הגעה…"
                />
                {usernameForBrowser}
                <PasswordField label="סיסמה (לפחות 6 תווים)" mark="req" data-k="password" onChange={set("password")} autoComplete="new-password" minLength={6} required />
                <PasswordField
                  label="אימות סיסמה"
                  mark="req"
                  data-k="password2"
                  onChange={(e) => setPassword2(e.target.value)}
                  error={passwordsMatch ? undefined : fieldErrors.password2}
                  autoComplete="new-password"
                  required
                />
              </>
            ) : (
              <>
                <Field label="שם העסק / החנות" data-k="business_name" defaultValue={form.business_name} onChange={set("business_name")} autoComplete="organization" required />
                <Field label="שם איש קשר" data-k="full_name" defaultValue={form.full_name} onChange={set("full_name")} autoComplete="name" required />
                <Field label="ח״פ / עוסק מורשה" data-k="vat_number" defaultValue={form.vat_number} onChange={set("vat_number")} inputMode="numeric" autoComplete="off" dir="ltr" required />
                <Field label="טלפון" data-k="phone" defaultValue={form.phone} onChange={set("phone")} type="tel" inputMode="tel" autoComplete="tel" dir="ltr" />
                {phoneHint}
                <Field label="אימייל" data-k="email" defaultValue={form.email} onChange={set("email")} type="email" inputMode="email" autoComplete="email" dir="ltr" required />
                {usernameForBrowser}
                <PasswordField label="סיסמה (לפחות 6 תווים)" data-k="password" onChange={set("password")} autoComplete="new-password" minLength={6} required />
                <PasswordField
                  label="אימות סיסמה"
                  data-k="password2"
                  onChange={(e) => setPassword2(e.target.value)}
                  error={passwordsMatch ? undefined : fieldErrors.password2}
                  autoComplete="new-password"
                  required
                />
              </>
            )}

            {error && (
              <div key={error} ref={toSight} role="alert" className={s.alert}>
                {error}
              </div>
            )}

            {/* Cloudflare Turnstile — remounted via key to force a fresh
                single-use token after a failed submit. Fails closed when the
                site key is not configured. */}
            <Turnstile key={turnstileResetKey} onToken={setTurnstileToken} action="signup" />

            {/* Looks disabled exactly when it is (:disabled) — the old inline
                style keyed off busy || !token, which is the same condition
                whenever the captcha is configured (and the button is disabled
                either way when it is not). */}
            <button
              type="submit"
              disabled={!submitAllowed}
              className={s.primary}
            >
              {busy ? (ADDR ? "שולח…" : "רגע…") : "פתיחת חשבון"}
            </button>
          </form>

          <p className={s.center}>
            כבר יש לכם חשבון?{" "}
            <button type="button" onClick={() => onSwitch("login")} className={s.linkBtn}>
              להתחברות
            </button>
          </p>
          </>
          )}
    </>
  );
}

// The small "required / optional" tag beside a label. Only used when the
// address flag is on (fields without a `mark` render exactly as before).
function LabelMark({ mark }: { mark?: "req" | "opt" }) {
  if (mark === "req") {
    return (
      <>
        {" "}
        <span aria-hidden="true" className={s.markReq}>
          *
        </span>{" "}
        <span className={s.markText}>חובה</span>
      </>
    );
  }
  if (mark === "opt") {
    return <span className={s.markText}> (לא חובה)</span>;
  }
  return null;
}

// dir="ltr" is passed explicitly by every caller whose value is not Hebrew —
// email, phone, ח.פ, מיקוד. On an RTL page a bare input inherits rtl, and the
// browser then renders "0501234567" with the caret jumping to the wrong end and
// "name@gmail.com" as ".name@gmail<caret>com" while it is being typed. The
// characters stored are right; what the customer sees while typing is not, and
// he retypes a correct address thinking he mistyped it.
function Field({
  label,
  mark,
  error,
  ...props
}: {
  label: string;
  mark?: "req" | "opt";
  error?: string;
} & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className={s.field}>
      <span className={s.label}>
        {label}
        <LabelMark mark={mark} />
      </span>
      <input
        {...props}
        aria-invalid={error ? true : undefined}
        className={s.input}
      />
      {error && (
        <span className={s.fieldError}>
          {error}
        </span>
      )}
    </label>
  );
}

// Same look as Field, with the shared show/hide password input inside.
function PasswordField({
  label,
  mark,
  error,
  ...props
}: {
  label: string;
  mark?: "req" | "opt";
  error?: string;
} & React.InputHTMLAttributes<HTMLInputElement>) {
  // Explicit htmlFor label: PasswordInput also renders the show/hide button,
  // and an implicit label must not wrap that second control.
  const id = useId();
  return (
    <div className={s.field}>
      <label htmlFor={id} className={s.label}>
        {label}
        <LabelMark mark={mark} />
      </label>
      <PasswordInput
        {...props}
        id={id}
        aria-invalid={error ? true : undefined}
        className={s.input}
      />
      {error && (
        <span role="alert" className={s.fieldError}>
          {error}
        </span>
      )}
    </div>
  );
}

// Same look as Field, for multi-line text (delivery notes).
function AreaField({
  label,
  mark,
  ...props
}: {
  label: string;
  mark?: "req" | "opt";
} & React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <label className={s.field}>
      <span className={s.label}>
        {label}
        <LabelMark mark={mark} />
      </span>
      <textarea
        {...props}
        rows={3}
        className={s.input}
      />
    </label>
  );
}
