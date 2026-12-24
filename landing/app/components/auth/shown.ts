// What the person sees and what the page knows, kept the same: small helpers of the entry forms.

/**
 * What the fields of a form really show, by their data-k.
 *
 * React does not always know it. On a slow line people type before the code of the
 * page is there, and some password managers put the text into a field without telling
 * the page. The next drawing would wipe it, and the button would send an empty field.
 * So the forms look at their fields once when they start, and again when they send.
 */
export function shown(form: HTMLFormElement | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const el of form?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("[data-k]") ?? []) out[el.dataset.k!] = el.value;
  return out;
}

/** As the ref of a refusal: it appears above the button he pressed, and on a small phone
 *  its last line, our phone number, was below the screen. Moves only if it has to. */
export function toSight(refusal: HTMLElement | null): void {
  refusal?.scrollIntoView({ block: "nearest" });
}

/** Something new stands under the title: up to it, when it is out of sight above. The
 *  bar at the top is measured: its height is not in the CSS yet when a press from
 *  before the code of the page is answered (AutoUpdate.tsx). */
export function toTitle(): void {
  const title = document.querySelector("#auth-panel h1"), bar = document.querySelector("header");
  if (!title) return;
  const hidden = title.getBoundingClientRect().top - Math.max(bar?.getBoundingClientRect().bottom ?? 0, 0) - 12;
  if (hidden < 0) window.scrollBy(0, hidden);
}

/**
 * An answer has taken the place of the form: the focus goes to it. The browser alone
 * does not move when the answer is higher than a small phone, or when it is shorter
 * than the form was: it stood behind the bar at the top.
 */
export function showAnswer(panel: HTMLElement | null): void {
  panel?.focus();
  toTitle();
}
