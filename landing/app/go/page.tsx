"use client";

// A customer opened his personal link (lib/customerLink.ts). Nothing to read and nothing to fill in: he is signed in and stands in
// the catalogue. Only when somebody else is signed in on this device he is asked, and a link that does not work says whom to call.

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "../../lib/auth";
import { BUSINESS_NAME, PHONE_DISPLAY, PHONE_TEL } from "../../lib/config";
import { cleanAddress, openLink, takeSecret, type Opened } from "../../lib/customerLink";
import { currentUid } from "../../lib/identity";
import { askUsual } from "../../lib/usual";
import s from "../status-page.module.css";

/** Out of the address before anything is drawn. In a variable of this page only: a refresh forgets it. */
let secret = takeSecret();
/** His usual products stand first in the catalogue: they are asked for before he gets there, but he does not wait for them. */
const USUAL_MS = 1_500;

type Step = Exclude<Opened, "in"> | "wait" | "none";
const WORDS: Record<"gone" | "busy" | "lost" | "none", [title: string, text: string]> = {
  gone: ["הקישור כבר לא פעיל", "התקשרו אלינו, ונשלח לכם קישור חדש."],
  busy: ["נסו שוב בעוד כמה דקות", "הקישור נפתח יותר מדי פעמים בזמן קצר. אם זה חוזר, התקשרו אלינו."],
  lost: ["לא הצלחנו להתחבר", "בדקו את החיבור לאינטרנט ונסו שוב. אם זה חוזר, התקשרו אלינו."],
  none: ["פתחו שוב את הקישור", "לחצו על הקישור בהודעה שקיבלתם מאיתנו. אם הוא לא אצלכם, התקשרו אלינו."],
};

export default function GoPage() {
  const router = useRouter();
  const { profile, isManager } = useAuth();
  const [step, setStep] = useState<Step>("wait");
  const title = useRef<HTMLHeadingElement>(null);

  const go = useCallback(async (anyway = false) => {
    const r = secret ? await openLink(secret, anyway).catch(() => "lost" as const) : currentUid() ? "in" : "none";
    if (r !== "in") { setStep(r); return; }
    await Promise.race([askUsual(), new Promise((ok) => { setTimeout(ok, USUAL_MS); })]);
    router.replace("/catalog");
  }, [router]);
  useEffect(() => {
    router.prefetch("/catalog");
    void Promise.resolve().then(() => go());
    // Next writes the address that it was started with once more when it wakes up, right after this.
    const awake = setTimeout(cleanAddress);
    // Another link, opened in the same tab: the page is not loaded again.
    const another = () => { const next = takeSecret(); if (next) { secret = next; setStep("wait"); void go(); } };
    window.addEventListener("hashchange", another);
    return () => { clearTimeout(awake); window.removeEventListener("hashchange", another); };
  }, [go, router]);
  const again = (anyway = false) => { setStep("wait"); void go(anyway); };
  useEffect(() => { if (step !== "wait") title.current?.focus(); }, [step]);

  const asks = typeof step === "object" ? step : null;
  const [head, text] = step === "wait" ? ["רגע, נכנסים…", "פותחים את הקטלוג עם המחירים שלכם."]
    : asks ? ["מישהו אחר מחובר במכשיר הזה", ""]
    : WORDS[step as keyof typeof WORDS];
  const here = profile?.business_name || profile?.full_name || "חשבון אחר";
  return (
    <main id="main-content" tabIndex={-1} className={`${s.main} ${s.full}`} data-autoupdate="wait">
      <div className={s.card} role="status">
        <span aria-hidden="true" className={s.icon}>🧸</span>
        <h1 ref={title} tabIndex={-1} className={s.title} style={{ outline: "none" }}>{head}</h1>
        {asks ? (
          <>
            <p className={s.text}>
              {isManager ? <>אתם מחוברים כמנהל. הקישור הזה מיועד ללקוח <b>{asks.other}</b>, וכניסה איתו תנתק אתכם במכשיר הזה.</>
                : <>מחובר עכשיו: <b>{here}</b>. הקישור הוא של <b>{asks.other}</b>.</>}
            </p>
            <div className={s.actions}>
              <button type="button" onClick={() => router.replace(isManager ? "/admin" : "/catalog")} className={isManager ? s.primary : s.secondary}>להישאר מחובר</button>
              <button type="button" onClick={() => again(true)} className={isManager ? s.secondary : s.primary}>להיכנס בתור {asks.other}</button>
            </div>
          </>
        ) : (
          <>
            <p className={s.text}>{text}</p>
            {step !== "wait" && (
              <div className={s.actions}>
                <a href={`tel:${PHONE_TEL}`} className={step === "lost" ? s.secondary : s.primary} style={{ gap: "0.5rem" }}><span aria-hidden="true">📞</span><bdi dir="ltr">{PHONE_DISPLAY}</bdi></a>
                {(step === "lost" || step === "busy") && <button type="button" onClick={() => again()} className={step === "lost" ? s.primary : s.secondary}>נסו שוב</button>}
              </div>
            )}
          </>
        )}
        <p className={s.foot}>{BUSINESS_NAME}</p>
      </div>
    </main>
  );
}
