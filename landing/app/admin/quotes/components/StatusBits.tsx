"use client";

// Small pieces the quotes screens share: pills, notices and the scan sound.

import type { ReactNode } from "react";
import {
  correctionStatusLabel, correctionTone, formatQty, MARK_LABEL, NOTE_LINE, PICK_LABEL, quoteErrorText, SENDING_OFF_TEXT,
  type CorrectionStatus, type FailedMark, type Mark, type PickStatus, type Products, type Tone, type Twice,
} from "../../../../lib/quotes";
import type { SendingStatus } from "./api";
import { smallBtn, TONE, toneBox, tonePill } from "./styles";

const PICK_TONE: Record<PickStatus, Tone> = { new: "neutral", picking: "warn", picked: "ok", packed: "ok", delivered: "info" };

export const PickPill = ({ status }: { status: PickStatus }) => <span style={tonePill(PICK_TONE[status] ?? "neutral")}>{PICK_LABEL[status] ?? status}</span>;
export const CorrectionPill = ({ status }: { status: CorrectionStatus }) => <span style={tonePill(correctionTone(status))}>{correctionStatusLabel(status)}</span>;
export const Pill = ({ tone, children }: { tone: Tone; children: ReactNode }) => <span style={tonePill(tone)}>{children}</span>;

export function Notice({ tone, children, testId, alert = false }: { tone: Tone; children: ReactNode; testId?: string; alert?: boolean }) {
  return <div role={alert ? "alert" : "note"} data-testid={testId} style={toneBox(tone)}>{children}</div>;
}

export function ErrorBox({ text, onRetry, busy = false }: { text: string; onRetry?: () => void; busy?: boolean }) {
  return (
    <div role="alert" style={{ ...toneBox("bad"), display: "flex", gap: "0.5rem", alignItems: "center", flexWrap: "wrap" }}>
      <span style={{ flex: "1 1 180px", minWidth: 0 }}>{text}</span>
      {onRetry && <button type="button" onClick={onRetry} disabled={busy} style={smallBtn}>{busy ? "טוען…" : "נסו שוב"}</button>}
    </div>
  );
}

/** Approved, sending is on, and it still will not go out by itself. */
export const notAllowedText = (isNew: boolean) => `הלקוח עוד לא ברשימת הלקוחות שמותר לשלוח אליהם, ולכן ${isNew ? "ההצעה ממתינה" : "התיקון ממתין"}. הבעלים מוסיף לקוחות במסך ההגדרות.`;
/** Without the need for an approval the database writes these words in place of a name. */
export const approvedBy = (name: string | null) => (name === "ללא אישור" ? "בלי אישור מנהל" : `אושר על ידי: ${name || "לא ידוע"}`);

/** Always visible while nothing is sent to Rivhit. Unknown = nothing is claimed. */
export function SendingNotice({ sending }: { sending: Pick<SendingStatus, "writes_enabled" | "env_off"> | null }) {
  if (!sending || (sending.writes_enabled && !sending.env_off)) return null;
  return <Notice tone="warn" testId="q-sending-off">{SENDING_OFF_TEXT}</Notice>;
}

const markText = (state: Mark["state"] | null, qty: number, of?: number) =>
  state === null ? "ניקוי סימון" : state === "partial" ? `${MARK_LABEL.partial} ${formatQty(qty)}${of ? ` מתוך ${formatQty(of)}` : ""}` : MARK_LABEL[state];

/** Marks the server refused. They are listed, never put on another line. */
export function FailedMarks({ failed, onDismiss, title = "סימונים שלא נשמרו", id }: { failed: readonly FailedMark[]; onDismiss: () => void; title?: string; id?: string }) {
  if (!failed.length) return null;
  return (
    <section id={id} aria-label={title} data-testid="q-failed-marks" style={{ ...toneBox("bad"), display: "grid", gap: "0.4rem" }}>
      <strong>{title} ({failed.length})</strong>
      <ul style={{ margin: 0, paddingInlineStart: "1.1rem", maxHeight: 220, overflowY: "auto" }}>
        {failed.map((f, i) => (
          <li key={i}>
            {f.line === NOTE_LINE ? `הערה: ${f.want.note}` : `${f.description}: ${markText(f.want.state, f.want.picked_qty, f.line_quantity)}`}
            {". "}{quoteErrorText({ code: f.code, value: f.value, message: "", retryable: false })}
          </li>
        ))}
      </ul>
      <button type="button" onClick={onDismiss} style={{ ...smallBtn, justifySelf: "start" }}>הבנתי, להסתיר</button>
    </section>
  );
}

/** Marks dropped by the server because the quote changed in Rivhit. */
export function DroppedMarks({ marks, products, onDismiss }: { marks: readonly Mark[]; products: Products; onDismiss?: () => void }) {
  if (!marks.length) return null;
  return (
    <section aria-label="סימונים שנמחקו" data-testid="q-dropped-marks" style={{ ...toneBox("warn"), display: "grid", gap: "0.4rem" }}>
      <strong>סימונים שנמחקו כי ההצעה השתנתה ({marks.length})</strong>
      <ul style={{ margin: 0, paddingInlineStart: "1.1rem", maxHeight: 220, overflowY: "auto" }}>
        {marks.map((m) => (
          <li key={m.line}>
            שורה {m.line}{products[String(m.item_id)] ? `, ${products[String(m.item_id)].name}` : ""}: {markText(m.state, m.picked_qty)}{m.marked_name ? ` (${m.marked_name})` : ""}{m.note ? `, ${m.note}` : ""}
          </li>
        ))}
      </ul>
      {onDismiss && <button type="button" onClick={onDismiss} style={{ ...smallBtn, justifySelf: "start" }}>הבנתי, להסתיר</button>}
    </section>
  );
}

/** Marked here and on another device at the same moment. The box may hold it twice. */
export function TwiceMarks({ marks, onDismiss }: { marks: readonly Twice[]; onDismiss: () => void }) {
  if (!marks.length) return null;
  return (
    <section role="alert" data-testid="q-twice" style={{ ...toneBox("bad"), background: TONE.bad.fg, color: "#fff", padding: "0.5rem 0.7rem", display: "grid", gap: "0.35rem" }}>
      <strong>{marks.length === 1 ? "זה כבר סומן" : "אלה כבר סומנו"} במכשיר אחר. לבדוק שלא נכנס פעמיים:</strong>
      <ul style={{ margin: 0, padding: 0, listStyle: "none", maxHeight: 96, overflowY: "auto" }}>
        {marks.map((m) => <li key={m.line} style={{ overflowWrap: "anywhere" }}>{m.description} · {m.state === "partial" ? `${formatQty(m.picked_qty)} מתוך ` : ""}{formatQty(m.line_quantity)} יח׳{m.name ? ` (${m.name})` : ""}</li>)}
      </ul>
      <button type="button" onClick={onDismiss} style={{ ...smallBtn, justifySelf: "start" }}>הבנתי</button>
    </section>
  );
}

// ------------------------------------------------------------- feedback ----

let audio: AudioContext | null = null;
function tone(freq: number, at: number, len: number, volume: number, type: OscillatorType): void {
  if (!audio) return;
  const o = audio.createOscillator();
  const g = audio.createGain();
  o.type = type;
  o.frequency.value = freq;
  g.gain.value = volume;
  o.connect(g).connect(audio.destination);
  o.start(audio.currentTime + at);
  o.stop(audio.currentTime + at + len);
}
/** A picker looks at the shelf, not at the screen: he has to HEAR the result. */
export function feedback(kind: "ok" | "done" | "bad"): void {
  try {
    if (!audio) audio = new AudioContext();
    if (audio.state === "suspended") void audio.resume();
    if (kind === "bad") { tone(180, 0, 0.22, 0.35, "square"); tone(140, 0.26, 0.3, 0.35, "square"); }
    else { tone(880, 0, 0.07, 0.12, "sine"); if (kind === "done") tone(1320, 0.09, 0.1, 0.12, "sine"); }
  } catch { /* no sound on this device */ }
  try { navigator.vibrate?.(kind === "bad" ? [200, 80, 200] : kind === "done" ? 60 : 25); } catch { /* not supported */ }
}
